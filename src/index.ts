import type { Context } from "@deepseek-ai/cordis";
import type {} from "@deepseek-ai/dsh-host-webserver";
import type { IncomingMessage } from "node:http";
import { readFile, realpath, access } from "node:fs/promises";
import { GallerySnapshots } from "./gallery-snapshot.js";
import { PackageInstaller, UpdateController } from "./updates.js";
import { join, dirname } from "node:path";
import { Config } from "./config.js";
import { invocationProgress } from "./invocations.js";
import { Worker } from "./worker.js";
import {
  readJobs,
  closeGalleryIndexes,
  restoreGalleryFlags,
  batchAction,
  imagePath,
  validId,
  type GalleryAction,
} from "./storage.js";
import { registerTools } from "./tools.js";
import { API, active } from "./shared.js";
import { deleteInputAsset, receiveAsset } from "./assets.js";
import { resolveConfig } from "./resolved-config.js";
import { listResources } from "./resources.js";
import { withCast } from "./cast-expand.js";
import { checkCastBook, groupsUsing, loadCastCatalog, mergePrompt, mutateCastBook, readCastBook, resolveCast, castGroup, slug } from "./cast.js";
import {
  readPresets,
  mutatePresets,
  loadPreset,
  exportPresets,
} from "./presets.js";
import { bundledSkill } from "./skill.js";
import { sshOptions } from "./remote-lifecycle.js";
import { registerConnectionTool, type ConnectionSettings } from "./connection-tools.js";
import { registerConfirmGate } from "./confirm-gate.js";
import { readPanelDraft, writePanelDraft } from "./panel-draft.js";
import { cancelPlan, confirmPlan, getPlan } from "./plans.js";
import { confirmFromPanel, publicPlan, sendPlanToPanel } from "./plan-tool.js";

export { Config };
export const name = "qwen-mlx-studio";
export const inject = ["webServer", "tools", "attachments"];
async function body(req: IncomingMessage, limit = 65536) {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw Error("请求过大");
    chunks.push(Buffer.from(chunk));
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}
export function apply(ctx: Context, config: Config = {}) {
  const current = () =>
    Object.fromEntries(
      Object.entries(config).map(([k, v]) => [
        k,
        v && typeof v === "object" && "get" in v
          ? (v as { get(): unknown }).get()
          : v,
      ]),
    ) as Config;
  const worker = new Worker(current);
  const gallerySnapshots = new GallerySnapshots();
  ctx.effect(() => () => { void worker.dispose().catch(() => {}); }, "qwen-studio SSH lifecycle");
  let updater: UpdateController | undefined;
  let updateError = "";
  const updateReady = (async () => {
    try {
      const installer = new PackageInstaller();
      const version = JSON.parse(await readFile(join(installer.paths.packageRoot, "package.json"), "utf8")).version as string;
      updater = new UpdateController(installer.paths.state, version, fn => worker.withMaintenance(fn), installer);
      await updater.init();
    } catch(e) { updateError = e instanceof Error ? e.message : String(e); }
  })();
  ctx.effect(() => () => { updater?.stop(); closeGalleryIndexes(); }, "qwen-studio updates and gallery index");
  registerTools(ctx, worker);
  registerConfirmGate(ctx, worker);
  (ctx.inject as unknown as (services: string[], callback: (owner: Context) => void) => void)(["settings"], (owner) => {
    registerConnectionTool(owner, worker, owner.get("settings") as ConnectionSettings);
  });
  (
    ctx.inject as unknown as (
      services: string[],
      callback: (owner: Context) => void,
    ) => void
  )(["skills"], (owner) => {
    const skills = owner.get("skills") as {
      register(skill: object): () => void;
    };
    for (const name of ["qwen-image", "qwen-image-refs", "qwen-image-cast", "qwen-image-craft", "qwen-image-comic", "qwen-image-manage", "studio-model-setup"]) {
      owner.effect(() => skills.register(bundledSkill(name)), name);
    }
  });
  for (const route of [
    "updates",
    "gallery-restore",
    "state",
    "progress",
    "jobs",
    "image",
    "action",
    "check",
    "attachment",
    "assets-upload",
    "settings",
    "resources",
    "presets",
    "cast",
    "panel-draft",
    "plan",
  ])
    ctx.effect(
      () =>
        ctx.webServer.register({
          kind: "exact",
          path: `${API}/${route}`,
          handler: async (req, res) => {
            const json = (status: number, value: unknown) => {
              res.writeHead(status, {
                "content-type": "application/json",
                "cache-control": "no-store",
              });
              res.end(JSON.stringify(value));
            };
            try {
              if (route === "attachment" && req.method === "POST") {
                const data = await body(req);
                const stored = await ctx.attachments.readImage(data.attachment);
                res.writeHead(200, {
                  "content-type": stored.ref.mediaType,
                  "cache-control": "private, max-age=86400",
                });
                res.end(stored.data);
                return;
              }
              const dir = worker.directory();
              if (route === "updates") {
                await updateReady;
                if(!updater) throw Error(updateError || "更新服务不可用");
                if(req.method === "GET") return json(200, { ...updater.snapshot(), backups: await updater.backups() });
                if(req.method === "POST") {
                  const data = await body(req);
                  if(data.action === "preferences") return json(200, await updater.preferences(data.preferences));
                  if(data.action === "check") return json(200, await updater.check());
                  if(data.action === "install") return json(200, await updater.install());
                  if(data.action === "rollback" && data.confirm === true) return json(200, await updater.rollback(data.id));
                  throw Error("更新操作无效；回滚需要明确确认");
                }
              }
              if(route === "gallery-restore" && req.method === "POST") {
                const data = await body(req);
                if(data.confirm !== true) throw Error("恢复收藏备份需要明确确认");
                return json(200, await restoreGalleryFlags(dir));
              }

              if (route === "settings") {
                const data = req.method === "POST" ? await body(req) : {};
                const effective = resolveConfig({
                  ...current(),
                  ...(data.config ?? {}),
                });
                if (effective.connectionMode === "remote") sshOptions(effective);
                return json(200, { effective, health: await worker.health() });
              }
              if (route === "resources" && req.method === "GET")
                return json(200, await listResources(resolveConfig(current())));
              if (route === "resources" && req.method === "POST") {
                const data = await body(req);
                if (data.action === "delete" && data.confirm === true) {
                  const target = String(data.id ?? "");
                  // 分组引用的是资源 id；删掉后分组会指向不存在的图，出图才报错。
                  // 这里提前拦住，并说明该先去哪个分组移除。
                  const used = groupsUsing(await readCastBook(dir), target);
                  if (used.length)
                    throw Error(
                      `这张图被 ${used.map((g) => `「${g.label}」（${g.roles.join("/")}）`).join("、")} 引用，删除后这些分组会失效；先在分组里移除它再删`,
                    );
                  return json(200, await deleteInputAsset(dir, target));
                }
                throw Error("资源操作无效；删除需要明确确认");
              }
              if (route === "presets") {
                const effective = resolveConfig(current());
                if (req.method === "GET")
                  return json(200, await readPresets(dir));
                if (req.method === "POST") {
                  const data = await body(req, 1024 * 1024);
                  if (data.action === "load" || data.action === "export") {
                    const store = await readPresets(dir),
                      preset = store.items.find((p) => p.id === data.id);
                    if (data.action === "export") {
                      if(data.id&&!preset)throw Error('预设不存在');
                      return json(200, exportPresets(store, data.id));
                    }
                    if (!preset) throw Error("预设不存在");
                    return json(200, await loadPreset(effective, preset));
                  }
                  return json(200, await mutatePresets(effective, data));
                }
              }

              if (route === "panel-draft") {
                // 面板草稿镜像到插件后端，Agent 才能「按面板当前设置出图」，
                // 也才能把方案送回面板让用户调整。
                if (req.method === "GET") return json(200, (await readPanelDraft(dir)) ?? { revision: 0, draft: null });
                if (req.method === "POST") {
                  const data = await body(req, 1024 * 1024);
                  return json(200, await writePanelDraft(dir, data.draft, {
                    from: "panel",
                    ...(data.clear_pending === true ? { pendingPlan: null } : {}),
                  }));
                }
              }
              if (route === "plan") {
                // 只有用户界面（对话里的方案卡片、高级设置面板）调用这里来确认方案。
                if (req.method === "GET") {
                  const id = new URL(req.url ?? "", "http://localhost").searchParams.get("id");
                  const plan = await getPlan(dir, id);
                  if (!plan) throw Error("方案不存在或已过期");
                  return json(200, publicPlan(plan));
                }
                if (req.method === "POST") {
                  const data = await body(req, 1024 * 1024);
                  if (data.action === "confirm" && data.from === "panel")
                    return json(200, publicPlan(await confirmFromPanel(worker, data.id, data.option, data.draft)));
                  if (data.action === "confirm")
                    return json(200, publicPlan(await confirmPlan(dir, data.id, data.option, "card")));
                  if (data.action === "cancel") return json(200, publicPlan(await cancelPlan(dir, data.id)));
                  if (data.action === "to_panel") {
                    const plan = await getPlan(dir, data.id);
                    if (!plan) throw Error("方案不存在或已过期");
                    return json(200, { ...(await sendPlanToPanel(worker, plan, data.option)), plan_id: plan.id });
                  }
                  throw Error("方案操作无效");
                }
              }
              if (route === "cast") {
                const effective = resolveConfig(current());
                if (req.method === "GET") {
                  // check=1 才算 issues：算 issues 需要 listResources 扫全部导入资源，
                  // 而创作页的「从分组开始」下拉只要 id/label，不该为它付这份成本。
                  const book = await readCastBook(dir);
                  const wantsCheck = /[?&]check=1(?:&|$)/.test(req.url ?? "");
                  if (!wantsCheck) return json(200, { ...book, issues: [] });
                  const { catalog } = await loadCastCatalog(dir, effective);
                  return json(200, { ...book, issues: checkCastBook(book, catalog).issues });
                }
                const { book, catalog } = await loadCastCatalog(dir, effective);
                const data = await body(req, 1024 * 1024);
                const action = String(data.action ?? "");
                if (action === "resolve") {
                  if (!Number.isInteger(data.revision) || data.revision !== book.revision)
                    throw Error("分组已在其他地方更新，请刷新后重试");
                  return json(200, resolveCast(
                    book,
                    catalog,
                    String(data.name ?? ""),
                    data.pose ? String(data.pose) : undefined,
                    undefined,
                    {
                      ...(Number.isInteger(data.per_role) ? { perRole: data.per_role } : {}),
                      ...(Array.isArray(data.roles) ? { roles: data.roles } : {}),
                      ...(Array.isArray(data.tags) ? { tags: data.tags } : {}),
                    },
                  ));
                }
                if (action === "check") return json(200, checkCastBook(book, catalog));
                if (action === "delete") {
                  if (data.confirm !== true) throw Error("删除分组需要明确确认");
                  if (!Number.isInteger(data.revision) || data.revision !== book.revision)
                    throw Error("分组已在其他地方更新，请刷新后重试");
                  const removed = await mutateCastBook(dir, (state) => {
                    const target = state.groups.find((group) => group.id === data.id || group.label === data.name);
                    if (!target) throw Error("分组不存在");
                    state.groups = state.groups.filter((group) => group !== target);
                    return target;
                  });
                  return json(200, { deleted: { id: removed.id, label: removed.label } });
                }
                if (!["save", "rename"].includes(action)) throw Error("分组操作无效");
                if (!Number.isInteger(data.revision) || data.revision !== book.revision)
                  throw Error("分组已在其他地方更新，请刷新后重试");
                const saved = await mutateCastBook(dir, (state) => {
                  const existing = data.id
                    ? state.groups.find((group) => group.id === data.id)
                    : undefined;
                  const group = castGroup(
                    {
                      id: existing?.id ?? slug(String(data.label ?? data.name ?? "")),
                      label: data.label ?? data.name,
                      aliases: data.aliases ?? existing?.aliases ?? [],
                      note: data.note ?? existing?.note,
                      members: data.members ?? existing?.members ?? [],
                      prompt: mergePrompt(existing?.prompt ?? {}, data.prompt),
                      loras: data.loras ?? existing?.loras ?? [],
                      size: data.size ?? existing?.size,
                    },
                    existing?.id,
                  );
                  if (existing) state.groups[state.groups.indexOf(existing)] = group;
                  else {
                    if (state.groups.some((item) => item.id === group.id))
                      throw Error(`分组 id ${group.id} 已存在`);
                    state.groups.push(group);
                  }
                  return group;
                });
                return json(200, { revision: (await loadCastCatalog(dir, effective)).book.revision, group: saved });
              }
              if (route === "assets-upload" && req.method === "POST") {
                if (worker.mode() === "remote" && !await worker.capabilities())
                  throw Error("该远程服务不支持高级资源，请使用 Qwen 网关");
                return json(
                  201,
                  await worker.withActivity(() => receiveAsset(
                    req,
                    dir,
                    resolveConfig(current()).pythonPath,
                  )),
                );
              }
              if (route === "progress" && req.method === "POST") {
                const data = await body(req);
                return json(
                  200,
                  await invocationProgress(
                    dir,
                    data.call_id ?? "",
                    data.prompt ?? "",
                    Number(data.since ?? 0),
                    data.session_id ?? "",
                  ),
                );
              }
              if (route === "state" && req.method === "GET") {
                await worker.sync();
                const [jobs, health] = await Promise.all([
                  readJobs(dir),
                  worker.health(),
                ]);
                // Old interrupted jobs remain visible and retryable even while service is stopped.
                for (const job of jobs)
                  if (
                    active(job) &&
                    job.worker_pid &&
                    (job.source === "remote" || health.status === "offline")
                  ) {
                    try {
                      process.kill(job.worker_pid, 0);
                    } catch {
                      job.status = "failed";
                      job.error = "服务已停止，任务未完成，请重试";
                    }
                  }
                const prior = new URL(req.url ?? "", "http://localhost").searchParams.get("revision");
                return json(200, {
                  ...gallerySnapshots.project(jobs, prior),
                  apiVersion: 10,
                  remoteImageMode: current().remoteImageMode ?? "quality",
                  remoteAdvanced: worker.mode() === "remote" && Boolean(await worker.capabilities().catch(() => null)),
                  referenceEditSupported: (await worker.referenceEditing()).supported,
                  health:
                    worker.mode() === "remote"
                      ? { ...health, busy: Boolean(health.busy || worker.remote.size > 0) }
                      : health,
                  directory: dir,
                  idleMinutes: current().localMfluxIdleMinutes ?? 10,
                  mode: worker.mode(),
                  configured:
                    worker.mode() === "remote"
                      ? Boolean(current().remoteBaseURL)
                      : await Promise.all([
                          access(resolveConfig(current()).pythonPath),
                          access(resolveConfig(current()).modelPath),
                        ])
                          .then(() => true)
                          .catch(() => false),
                });
              }
              if (route === "check" && req.method === "POST")
                return json(200, await worker.check());
              if (route === "jobs" && req.method === "POST") {
                // 面板提交与工具提交走同一套分组展开，避免两条路径行为不一致。
                const raw = (await body(req)) as Record<string, any>;
                const expanded = await withCast(worker, raw);
                return json(202, await worker.post("/v1/jobs", expanded.args, true));
              }
              if (route === "action" && req.method === "POST") {
                const data = await body(req);
                if (data.action === "unload")
                  return json(200, await worker.post("/v1/unload", {}));
                if (data.action === "cancel") {
                  if (!validId(data.id ?? "")) throw Error("任务ID无效");
                  return json(
                    200,
                    await worker.post("/v1/cancel", { id: data.id }),
                  );
                }
                if (data.action === "purge" && data.confirm !== true)
                  throw Error("永久删除需要明确确认");
                return json(
                  200,
                  await batchAction(
                    dir,
                    data.ids ?? [data.id],
                    data.action as GalleryAction,
                    data.value,
                  ),
                );
              }
              if (route === "image" && req.method === "GET") {
                const url = new URL(req.url ?? "", "http://localhost"),
                  id = url.searchParams.get("id") ?? "";
                if (!validId(id)) throw Error("图片ID无效");
                let path = await imagePath(dir, id);
                if (url.searchParams.get("reference") === "1") {
                  const expected = join(dirname(path), "reference.png");
                  path = await realpath(expected);
                  if (path !== expected) throw Error("参考图片路径无效");
                }
                const image = await readFile(path);
                res.writeHead(200, {
                  "content-type": "image/png",
                  "cache-control": "private, max-age=86400",
                  ...(url.searchParams.has("download")
                    ? {
                        "content-disposition": `attachment; filename="qwen-${id.slice(0, 8)}.png"`,
                      }
                    : {}),
                });
                res.end(image);
                return;
              }
              json(405, { error: "不支持的请求" });
            } catch (error) {
              if (!res.headersSent)
                json(500, {
                  error: error instanceof Error ? error.message : String(error),
                });
            }
          },
        }),
      "qwen-studio: " + route,
    );
}
