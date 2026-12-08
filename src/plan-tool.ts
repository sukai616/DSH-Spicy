import type { Context } from "@deepseek-ai/cordis";
import { defineTool } from "@deepseek-ai/dsh-tools";
import { realpath } from "node:fs/promises";
import type { Worker } from "./worker.js";
import { generationParameters } from "./generation-parameters.js";
import { ASPECT_RATIOS, generationPayload, type CreationDraft } from "./client/creation-draft.js";
import { LORA_NOTES_PARAMETER, parseLoraMeta, writeLoraNotes } from "./lora-meta.js";
import { confirmMode } from "./confirm-gate.js";
import { normalizeLoraURL } from "./lora-import.js";
import { draftFromSettings } from "./workspace-tools.js";
import { listResources } from "./resources.js";
import { resolveConfig } from "./resolved-config.js";
import { resolveCombos } from "./lora-combos.js";
import { checkGeneration } from "./plan-check.js";
import { panelDraft, readPanelDraft, writePanelDraft } from "./panel-draft.js";
import {
  MAX_PLAN_OPTIONS,
  cancelPlan,
  confirmPlan,
  createPlan,
  getPlan,
  type Plan,
  type PlanOption,
} from "./plans.js";

export const PLAN_KIND = "qwen-studio-plan";
const CAST_KEYS = ["cast", "pose", "extra", "roles", "tags", "per_role"] as const;
const OPTION_LETTERS = ["A", "B", "C"];

async function plainRemote(worker: Worker) {
  return worker.mode() === "remote" && !(await worker.capabilities().catch(() => null));
}

/** Panel draft → qwen_generate_image arguments (same conversion the panel uses to submit). */
export async function argsFromDraft(worker: Worker, draft: CreationDraft, prompt?: string) {
  const text = prompt?.trim() || draft.prompt.trim();
  if (!text) throw Error("面板里还没有画面描述；请在调用时给出 prompt");
  const { id: _, lora_names: __, ...payload } = generationPayload(
    { ...draft, prompt: text },
    await plainRemote(worker),
    "",
  ) as Record<string, unknown>;
  return Object.fromEntries(Object.entries(payload).filter(([, v]) => v !== null && v !== undefined));
}

/** Plan option arguments → panel draft, with real LoRA display names. */
export async function draftFromArgs(worker: Worker, args: Record<string, any>) {
  const lost = CAST_KEYS.filter((k) => k !== "cast" && args[k] !== undefined);
  const settings: Record<string, any> = { width: 896, height: 1216 };
  for (const [key, value] of Object.entries(args))
    if (key !== "prompt" && !(CAST_KEYS as readonly string[]).includes(key) && value !== undefined) settings[key] = value;
  const draft = draftFromSettings(settings);
  const { items } = await listResources(resolveConfig(worker.transportConfig()));
  for (const lora of draft.loras) {
    const canonical = await realpath(lora.path).catch(() => null);
    const found = items.find((r) => r.kind === "lora" && r.path === canonical);
    if (found) lora.name = found.name;
  }
  draft.prompt = typeof args.prompt === "string" ? args.prompt : "";
  if (typeof args.cast === "string" && args.cast.trim()) {
    draft.castId = args.cast.trim();
    draft.castLabel = args.cast.trim();
  }
  return { draft, lost };
}

/** Check one option and turn it into a stored plan option, or explain why not. */
export async function planOption(worker: Worker, input: Record<string, any>, index: number) {
  const { label, reason, download, ...args } = input;
  const check = await checkGeneration(worker, args);
  const errors = [...check.errors];
  let extra: Pick<PlanOption, "download"> = {};
  if (download !== undefined) {
    const d = download as Record<string, unknown>;
    if (typeof d?.url !== "string" || typeof d?.name !== "string") errors.push("download 需要 name 和 url");
    else {
      try {
        normalizeLoraURL(d.url);
      } catch (e) {
        errors.push((e as Error).message);
      }
      extra = {
        download: {
          name: d.name.slice(0, 120),
          url: d.url.slice(0, 500),
          ...(typeof d.page === "string" ? { page: d.page.slice(0, 500) } : {}),
          ...(typeof d.why === "string" ? { why: d.why.slice(0, 300) } : {}),
        },
      };
    }
  }
  const option: PlanOption = {
    label: (typeof label === "string" && label.trim() ? label.trim() : `方案${OPTION_LETTERS[index] ?? index + 1}`).slice(0, 40),
    reason: typeof reason === "string" ? reason.trim().slice(0, 600) : "",
    ...extra,
    args,
    summary: extra.download ? [`需要先下载 LoRA：${extra.download.name}`, ...check.summary] : check.summary,
    warnings: check.warnings,
  };
  return { option, errors };
}

/** The agent's plan → the panel (user adjusts there, then 完成设置 confirms). */
export async function sendPlanToPanel(worker: Worker, plan: Plan, option: unknown) {
  const index = option === undefined || option === null ? (plan.chosen ?? 0) : Number(option);
  const chosen = plan.options[index];
  if (!chosen) throw Error("方案选项无效");
  if (plan.status === "cancelled") throw Error("方案已取消");
  const { draft, lost } = await draftFromArgs(worker, chosen.args as Record<string, any>);
  await writePanelDraft(worker.directory(), draft, {
    from: "agent",
    pendingPlan: { id: plan.id, option: index, label: chosen.label },
  });
  return { index, lost };
}

/** 完成设置 in the panel: the panel's draft becomes the confirmed option. */
export async function confirmFromPanel(worker: Worker, id: unknown, option: unknown, input: unknown) {
  const draft = panelDraft(input),
    dir = worker.directory(),
    plan = await getPlan(dir, id);
  if (!plan) throw Error("方案不存在或已过期");
  const index = Number(option ?? plan.chosen ?? 0),
    original = plan.options[index];
  if (!original) throw Error("方案选项无效");
  const args: Record<string, unknown> = await argsFromDraft(
    worker,
    draft,
    draft.prompt.trim() ? undefined : String(original.args.prompt ?? ""),
  );
  // The panel cannot show pose/extra/roles/tags/per_role; keep them from the agent's option.
  for (const key of CAST_KEYS)
    if (key !== "cast" && original.args[key] !== undefined && args.cast) args[key] = original.args[key];
  const check = await checkGeneration(worker, args);
  if (check.errors.length) throw Error("面板设置无法生成：" + check.errors.join("；"));
  const confirmed = await confirmPlan(dir, plan.id, index, "panel", {
    args,
    summary: check.summary,
    warnings: check.warnings,
  });
  await writePanelDraft(dir, draft, { from: "panel", pendingPlan: null });
  return confirmed;
}

export function publicPlan(plan: Plan) {
  return {
    plan_id: plan.id,
    title: plan.title,
    status: plan.status,
    chosen: plan.chosen ?? null,
    confirmed_by: plan.confirmed_by ?? null,
    job_ids: plan.job_ids,
    options: plan.options.map((o, i) => ({
      option: i,
      label: o.label,
      reason: o.reason,
      download: o.download ?? null,
      summary: o.summary,
      warnings: o.warnings,
      args: o.args,
    })),
  };
}

const output = {
  schema: {
    type: "object",
    properties: { result: { type: "string", required: true } },
    additionalProperties: false,
  },
  render: (_args: unknown, value: { result: string }) => [{ type: "text" as const, text: value.result }],
  presentationMeta: (_args: unknown, value: { result: string }) => {
    try {
      const data = JSON.parse(value.result);
      if (data?.card === true && typeof data.plan_id === "string")
        return { kind: PLAN_KIND, plan_id: data.plan_id, title: String(data.title ?? "") };
    } catch {}
    return { kind: "qwen-studio-plan-info" };
  },
} as const;

const { prompt: promptSpec, ...settingSpecs } = generationParameters;

/** What the agent needs to know about the machine before recommending a route. */
export async function environment(worker: Worker) {
  const mode = worker.mode(),
    edit = await worker.referenceEditing().catch((e: Error) => ({ supported: false, reason: e.message })),
    capabilities = mode === "remote" ? await worker.capabilities().catch(() => null) : null;
  return {
    mode,
    reference_edit: edit,
    remote_capabilities: capabilities,
    confirm_mode: confirmMode(worker.transportConfig()),
    sizes: ASPECT_RATIOS.map((r) => ({ ratio: r.label, draft: r.sizes[0], medium: r.sizes[1], official: r.sizes[2] })),
    limits:
      mode === "remote"
        ? capabilities
          ? "远程 Qwen 网关：能力以 remote_capabilities 为准；质量档才有负向词和 CFG"
          : "远程普通 Images 接口：只支持基础文生图，不支持参考图、LoRA、结构控制、局部重绘"
        : "本机 Turbo：固定 8 步、CFG 只能 1、不支持负向词（改写成正面描述）；总像素不超过约 6.5MP（2560²）；生成串行排队",
    timing:
      mode === "remote"
        ? "远程耗时取决于服务器 GPU，没有本机实测数"
        : "本机 24GB 实测：文生图 1024×1280 约 6 分钟、2048² 约 23 分钟；参考编辑（多图+LoRA）768×1376 约 14 分钟、官方档 35–40 分钟；双图+LoRA 约 20 分钟。默认用中档，用户要定稿再上官方档",
    structure_control: "结构控制与局部重绘需要模型目录里有 Qwen-Image-2.1 ControlNet-Union 权重；不确定时先用快稿尺寸试一次",
  };
}

export function registerPlanTool(ctx: Context, worker: Worker) {
  ctx.tools.register(
    defineTool({
      name: "qwen_image_plan",
      description:
        "Recommend and confirm Qwen image settings before generating. Read-only for images: never starts the model. " +
        "action=propose: give 1–3 complete options (each a full qwen_generate_image argument set with its own prompt, plus label and a one-sentence reason in the user's language). The plugin checks every option against real resources, LoRA notes and the current backend; any error rejects the whole proposal so fix it and propose again. A valid proposal is shown to the user as a plan card and ENDS YOUR TURN: wait for the user's choice. " +
        "After the user picks or confirms, call qwen_generate_image with only plan_id (and option when there are several); never copy the settings back by hand. " +
        "action=resources: LoRA library with each LoRA's notes (description, use cases, trigger words, recommended weight, verified modes, conflicts) plus the built-in combinations 纪实真实/商业锐利/干净美颜 resolved to real paths — read this before recommending LoRAs. " +
        "action=from_panel: read the user's current advanced-settings panel draft as generation arguments (use when the user says to use the panel settings). " +
        "action=to_panel: load one option into the panel so the user can adjust it; clicking 完成设置 there confirms it. " +
        "action=lora_notes: write what a library LoRA is for (from its model card or the user) into its notes file, so later recommendations use it. " +
        "action=get: read a plan's status. action=cancel: drop a plan the user rejected. " +
        "You cannot confirm a plan yourself: only the user's click on the plan card or in the panel does.",
      timeoutMs: 120000,
      parameters: {
        action: { type: "string", required: true, description: "propose, resources, from_panel, to_panel, lora_notes, get or cancel." },
        path: { type: "string", description: "lora_notes: the LoRA path exactly as resources returned it." },
        notes: { ...LORA_NOTES_PARAMETER, description: "lora_notes: " + LORA_NOTES_PARAMETER.description },
        title: { type: "string", description: "propose: short plan title in the user's language, e.g. 产品主图 LoRA 方案." },
        options: {
          type: "array",
          description: `propose: 1–${MAX_PLAN_OPTIONS} options. Put the recommended one first. Offer a no-LoRA option when LoRA is optional.`,
          items: {
            type: "object",
            properties: {
              label: { type: "string", description: "Short name, e.g. 方案A · 商业锐利." },
              reason: { type: "string", description: "Why this fits the request, one or two sentences." },
              download: {
                type: "object",
                additionalProperties: false,
                description: "Only for an option that needs a Qwen-Image-2.1 LoRA found by web search and not yet in the library: name, url (the .safetensors file on Hugging Face/Civitai/ModelScope), page (model card) and why. Do not put that LoRA in lora_paths; the rest of the settings must already be valid.",
                properties: {
                  name: { type: "string", required: true },
                  url: { type: "string", required: true },
                  page: { type: "string" },
                  why: { type: "string" },
                },
              },
              prompt: { ...promptSpec },
              cast: { type: "string", description: "Optional resource-library group, same as qwen_generate_image cast." },
              pose: { type: "string", description: "Only with cast." },
              extra: { type: "string", description: "Only with cast." },
              per_role: { type: "integer", description: "Only with cast." },
              ...settingSpecs,
            },
            additionalProperties: false,
          },
        },
        plan_id: { type: "string", description: "to_panel/get/cancel: the plan id returned by propose." },
        option: { type: "integer", description: "to_panel: which option (0-based), default the chosen or first." },
        prompt: { type: "string", description: "from_panel: picture description to use when the panel has none or the user gave a new one." },
      },
      output,
      async execute(raw, exec) {
        const args = raw as Record<string, any>,
          dir = worker.directory();
        if (args.action === "resources") {
          const { items, warnings } = await listResources(resolveConfig(worker.transportConfig()));
          const loras = items
            .filter((r) => r.kind === "lora")
            .map((r) => ({ name: r.name, path: r.path, documented: r.documented ?? false, ...(r.meta ?? {}) }));
          return {
            result: JSON.stringify({
              environment: await environment(worker),
              loras,
              combos: resolveCombos(items),
              undocumented: loras.filter((l) => !l.documented).map((l) => l.name),
              warnings,
              note:
                "推荐 LoRA 时按 description/use_cases 匹配用户需求，权重用 default_scale 或 scale_range 内的值，带上 trigger_words；undocumented 的 LoRA 只按文件名猜用途时要向用户说明。" +
                "库里没有合适的就用网页搜索找 Qwen-Image-2.1 的 LoRA（Hugging Face / Civitai / ModelScope），读模型卡确认基底、触发词和权重，再作为方案选项提给用户；下载用 qwen_image_import(kind=lora, url, notes)。",
            }),
          };
        }
        if (args.action === "lora_notes") {
          const { items } = await listResources(resolveConfig(worker.transportConfig()));
          const canonical = await realpath(String(args.path ?? "")).catch(() => null);
          const lora = items.find((r) => r.kind === "lora" && r.path === canonical);
          if (!lora?.path) throw Error("LoRA 不在资源库；先用 action=resources 取真实 path");
          const notes = parseLoraMeta(args.notes ?? {});
          if (!Object.keys(notes).length) throw Error("notes 里没有可写入的字段");
          const written = await writeLoraNotes(lora.path, notes);
          return { result: JSON.stringify({ path: lora.path, meta: written.meta, note: "说明已写入，下次 resources 会读到。" }) };
        }
        if (args.action === "propose") {
          const options = args.options;
          if (!Array.isArray(options) || !options.length || options.length > MAX_PLAN_OPTIONS)
            throw Error(`options 需要 1–${MAX_PLAN_OPTIONS} 个完整方案`);
          const checked = await Promise.all(options.map((o: Record<string, any>, i: number) => planOption(worker, o ?? {}, i)));
          const failed = checked.flatMap((c) => c.errors.map((e) => `${c.option.label}：${e}`));
          if (failed.length) throw Error("方案未通过检查，修正后重新提出：\n" + failed.join("\n"));
          const plan = await createPlan(dir, String(args.title ?? ""), checked.map((c) => c.option));
          exec.concludeTurn();
          return {
            result: JSON.stringify({
              card: true,
              ...publicPlan(plan),
              next: "方案卡片已显示给用户。本轮到此结束，等用户选择：用户点卡片确认后直接调用 qwen_generate_image(plan_id[, option])；用户用文字选择或修改时按其意见调用（修改则重新 propose）。不要自己确认方案。",
            }),
          };
        }
        if (args.action === "from_panel") {
          const state = await readPanelDraft(dir);
          if (!state) throw Error("面板还没有保存过设置；请用户先打开图像工坊的高级设置");
          const settings = await argsFromDraft(worker, state.draft, args.prompt);
          const check = await checkGeneration(worker, settings);
          return {
            result: JSON.stringify({
              settings,
              summary: check.summary,
              warnings: check.warnings,
              errors: check.errors,
              pending_plan: state.pending_plan ?? null,
              note: "这是面板当前设置。用户要直接按面板出图时，把 settings 原样传给 qwen_generate_image；要先给用户看就用 propose 作为一个方案。",
            }),
          };
        }
        const plan = await getPlan(dir, args.plan_id);
        if (!plan) throw Error("方案不存在或已过期；先 propose");
        if (args.action === "get") return { result: JSON.stringify(publicPlan(plan)) };
        if (args.action === "cancel") return { result: JSON.stringify(publicPlan(await cancelPlan(dir, plan.id))) };
        if (args.action === "to_panel") {
          const { index, lost } = await sendPlanToPanel(worker, plan, args.option);
          return {
            result: JSON.stringify({
              plan_id: plan.id,
              option: index,
              note:
                "已载入图像工坊的高级设置。请用户打开图像工坊调整，点「完成设置」即确认；确认后调用 qwen_generate_image(plan_id)。" +
                (lost.length ? `面板不显示 ${lost.join("、")}，确认时会沿用方案里的值。` : ""),
            }),
          };
        }
        throw Error("action 只支持 propose、resources、from_panel、to_panel、get、cancel");
      },
    }),
  );
}
