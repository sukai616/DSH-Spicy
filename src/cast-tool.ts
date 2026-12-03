import type { Context } from "@deepseek-ai/cordis";
import { defineTool } from "@deepseek-ai/dsh-tools";
import type { Worker } from "./worker.js";
import { resolveConfig } from "./resolved-config.js";
import {
  CAST_ROLES,
  ROLE_LABEL,
  isRole,
  mergePrompt,
  castGroup,
  checkCastBook,
  findGroup,
  groupsUsing,
  loadCastCatalog,
  mutateCastBook,
  orderedMembers,
  resolveCast,
  slug,
  type CastGroup,
  type CastRole,
} from "./cast.js";

const output = {
  schema: {
    type: "object",
    properties: { result: { type: "string", required: true } },
    additionalProperties: false,
  },
  render: (_args: unknown, value: { result: string }) => [
    { type: "text" as const, text: value.result },
  ],
} as const;

function findOrThrow(groups: CastGroup[], name: string) {
  const found = findGroup({ schemaVersion: 1, revision: 0, groups }, name);
  if ("candidates" in found) {
    const list = found.candidates ?? [];
    throw Error(
      list.length
        ? `“${name}”匹配到多个分组：${list.join("、")}；请用更精确的名称`
        : `没有名为“${name}”的分组；先用 action=list 查看`,
    );
  }
  return found.group;
}

/** 名称与别名在全库唯一，否则 resolve 会歧义。 */
function assertUnique(groups: CastGroup[], group: CastGroup, selfId?: string) {
  const keys = new Set<string>([group.label, ...group.aliases].map((k) => k.toLowerCase()));
  for (const other of groups) {
    if (other.id === selfId) continue;
    const otherKeys = [other.label, ...other.aliases].map((k) => k.toLowerCase());
    for (const key of otherKeys) {
      if (keys.has(key))
        throw Error(`名称或别名“${key}”已被分组 ${other.id}（${other.label}）占用`);
    }
  }
}

function summary(group: CastGroup) {
  const buckets: Record<string, number> = {};
  for (const member of group.members)
    buckets[member.role] = (buckets[member.role] ?? 0) + 1;
  return {
    id: group.id,
    label: group.label,
    aliases: group.aliases,
    members: group.members.length,
    buckets,
    ...(group.size ? { size: group.size } : {}),
    ...(group.loras.length ? { loras: group.loras.length } : {}),
    updated_at: group.updatedAt,
  };
}

export function registerCastTool(ctx: Context, worker: Worker) {
  ctx.tools.register(
    defineTool({
      name: "qwen_image_cast",
      description:
        "Resource-library groups (角色/姿势分组): name a set of imported reference images once, then reuse it by name. When the user says \"use <someone>\" / 用某个人 / 拿某人的图, resolve that name here (or pass cast=<name> to qwen_generate_image) instead of hand-assembling source_image_ids. A group stores only resource ids plus a role for each member (pose/face/body/outfit/scene/style), optional prompt templates written with {{face}} {{body}} placeholders, and optional default LoRAs and size. Read-only actions: list, show, resolve, check, where. Writes need the revision from list; actions create, update, delete, add, remove. resolve returns the exact source_image_ids order, the <imageN> mapping, and for every image its kind/size/tags so you can judge whether it actually suits the role (role and kind are many-to-many; nothing blocks a mismatched pick, so look before you generate), plus the prompt prefix with placeholders already substituted — pass those to qwen_generate_image, or simply pass cast=\"<name>\" there and it expands the same plan. Never invent asset ids: get them from qwen_image_resources or qwen_image_import first.",
      timeoutMs: 60000,
      parameters: {
        action: {
          type: "string",
          required: true,
          description:
            "list, show, resolve, check, where (read-only); create, update, delete, add, remove (writes).",
        },
        name: {
          type: "string",
          description:
            "Group id, label or alias. For create this is not needed (label generates the id).",
        },
        revision: {
          type: "integer",
          description:
            "Required for update and delete: the revision returned by list. add and remove also accept it and will reject a stale value.",
        },
        label: { type: "string", description: "create/update: display name, 1–40 characters." },

        aliases: {
          type: "array",
          items: { type: "string" },
          description: "create/update: extra names the user may say, e.g. 小林, Lin. Must stay unique across groups.",
        },
        note: { type: "string", description: "create/update: free-form note, at most 200 characters." },
        role: {
          type: "string",
          description: `add: preset role for the added assets — ${CAST_ROLES.join(" / ")}. The role decides which prompt sentence the image drives (face → "match exactly", body → "copy proportions", scene → "background per"), so it is a closed set.`,
        },
        tags: {
          type: "array",
          items: { type: "string" },
          description: "add/update member: free-form tags for human lookup (左脸特写, 纹身, 咖啡店). Tags never enter the prompt; they only let you filter members later with tags=...",
        },
        asset_ids: {
          type: "array",
          items: { type: "string" },
          description:
            "add/remove: 32-character resource ids from qwen_image_resources. add appends them to the given role bucket; remove detaches them from the group.",
        },
        rank: {
          type: "integer",
          description: "add: optional rank inside the role bucket (1 = the one the {{role}} placeholder points at).",
        },
        member_note: { type: "string", description: "add: optional note stored on each added member." },
        prompt: {
          type: "object",
          description:
            "update: one prompt sentence per role, overriding the default for that role. Each may reference members as {{face}} {{body}} {{pose}} {{scene}} etc. Omitted roles fall back to the built-in sentence for that role. banned is a list of wordings to avoid for this subject (reminder only; local Turbo takes no negative prompt).",
          properties: {
            pose: { type: "string" },
            face: { type: "string" },
            body: { type: "string" },
            outfit: { type: "string" },
            scene: { type: "string" },
            style: { type: "string" },
            banned: { type: "array", items: { type: "string" } },
          },
          additionalProperties: false,
        },
        loras: {
          type: "array",
          description: "update: default LoRAs for this group (absolute .safetensors paths from qwen_image_resources).",
          items: {
            type: "object",
            properties: {
              path: { type: "string", required: true },
              scale: { type: "number" },
            },
            additionalProperties: false,
          },
        },
        size: { type: "string", description: "update: default size for this group, e.g. 768x1376 (multiples of 32)." },
        members: {
          type: "array",
          description: "update: replace the whole member list (each item assetId, role, rank?, tags?, note?).",
          items: {
            type: "object",
            properties: {
              assetId: { type: "string", required: true },
              role: { type: "string", required: true },
              rank: { type: "integer" },
              tags: { type: "array", items: { type: "string" } },
              note: { type: "string" },
            },
            additionalProperties: false,
          },
        },
        pose: {
          type: "string",
          description:
            "resolve: a pose group name or a 32-character control asset id. Its pose image is placed first, matching the edit-mode rule that the pose image must be <image1>.",
        },
        extra: {
          type: "string",
          description: "resolve: comma-separated extra group names merged in before resolving. Append `:role1|role2` to limit what that group contributes, e.g. extra=\"角色B:body|pose\".",
        },
        roles: {
          type: "array",
          items: { type: "string" },
          description: "resolve: restrict to these roles. Omit to take one image per role that exists.",
        },
        per_role: {
          type: "integer",
          description: "resolve: how many images per role, default 1 (max 8 total).",
        },
        asset_id: {
          type: "string",
          description: "where: a 32-character resource id to look up in all groups.",
        },
        confirm: {
          type: "boolean",
          description: "delete: must be true. Deleting a group is irreversible; pass the exact label in `name` so an accidental call cannot wipe the wrong one.",
        },
      },
      output,
      async execute(args: Record<string, any>) {
        const dir = worker.directory();
        const config = resolveConfig(worker.transportConfig());
        const action = String(args.action ?? "");
        const readOnly = ["list", "show", "resolve", "check", "where"];
        if (![...readOnly, "create", "update", "delete", "add", "remove"].includes(action))
          throw Error("动作无效：list / show / resolve / check / where / create / update / delete / add / remove");

        if (action === "list") {
          const { book, catalog } = await loadCastCatalog(dir, config);
          const health = checkCastBook(book, catalog);
          return {
            result: JSON.stringify({
              revision: book.revision,
              groups: book.groups.map(summary),
              issues: health.issues,
              note: "分组只存资源 id。名字、别名、id 都能用于 cast 参数；resolve 看解析结果。",
            }),
          };
        }

        if (action === "where") {
          const { book } = await loadCastCatalog(dir, config);
          const assetId = String(args.asset_id ?? "");
          if (!/^[a-f0-9]{32}$/.test(assetId))
            throw Error("asset_id 需要 32 位资源 id");
          return {
            result: JSON.stringify({ asset_id: assetId, groups: groupsUsing(book, assetId) }),
          };
        }

        if (action === "resolve") {
          const { book, catalog } = await loadCastCatalog(dir, config);
          // 与 expandCastArgs 走同一套筛选，否则「先 resolve 看一眼」拿到的图序
          // 会和真正生成时不一样。
          const extras: Record<string, string> = {};
          if (typeof args.extra === "string")
            for (const [index, value] of args.extra.split(/[,，]/).entries()) {
              const trimmed = value.trim();
              if (trimmed) extras[`extra${index}`] = trimmed;
            }
          const roles = Array.isArray(args.roles)
            ? args.roles.filter(isRole)
            : typeof args.roles === "string"
              ? args.roles.split(/[,，]/).map((r: string) => r.trim()).filter(isRole)
              : undefined;
          const tags = Array.isArray(args.tags)
            ? args.tags.map(String)
            : typeof args.tags === "string"
              ? args.tags.split(/[,，]/).map((t: string) => t.trim()).filter(Boolean)
              : undefined;
          const plan = resolveCast(
            book,
            catalog,
            String(args.name ?? ""),
            args.pose ? String(args.pose) : undefined,
            extras,
            {
              ...(Number.isInteger(args.per_role) ? { perRole: args.per_role } : {}),
              ...(roles?.length ? { roles } : {}),
              ...(tags?.length ? { tags } : {}),
            },
          );
          return {
            result: JSON.stringify({
              ...plan,
              reference_mode: "edit",
              note: "把 source_image_ids、prompt_prefix 与完整场景描述合并；也可以用 qwen_generate_image(cast=...) 让它自动展开同一份计划。banned 只作提醒，本机 Turbo 不传负向词，请在正面描述里避开。",
            }),
          };
        }

        if (action === "check") {
          const { book, catalog } = await loadCastCatalog(dir, config);
          return { result: JSON.stringify(checkCastBook(book, catalog)) };
        }

        if (action === "create") {
          const created = await mutateCastBook(dir, (book) => {
            const group = castGroup({
              label: args.label ?? args.name,
              aliases: args.aliases ?? [],
              note: args.note,
            }, slug(String(args.label ?? args.name ?? "")));
            if (book.groups.some((item) => item.id === group.id))
              throw Error(`分组 id ${group.id} 已存在`);
            assertUnique(book.groups, group);
            book.groups.push(group);
            return group;
          });
          return {
            result: JSON.stringify({
              created: summary(created),
              note: "分组已建好但还没有成员。用 add 指定 role 把资源 id 加进来：脸→face，身材→body，穿搭→outfit，场景→scene，姿势→pose。一个分组可以只放其中一种。",
            }),
          };
        }

        if (action === "show") {
          const { book, catalog } = await loadCastCatalog(dir, config);
          const group = findOrThrow(book.groups, String(args.name ?? ""));
          const byId = new Map(catalog.map((item) => [item.id, item]));
          let plan: unknown = null;
          try {
            plan = resolveCast(book, catalog, group.id);
          } catch (error) {
            plan = { error: (error as Error).message };
          }
          return {
            result: JSON.stringify({
              revision: book.revision,
              group: {
                ...summary(group),
                prompt: group.prompt,
                loras: group.loras,
                note: group.note ?? null,
              },
              members: orderedMembers(group).map((member) => ({
                asset_id: member.assetId,
                role: member.role,
                rank: member.rank,
                tags: member.tags ?? [],
                name: byId.get(member.assetId)?.name ?? "(资源已删除)",
                kind: byId.get(member.assetId)?.kind ?? null,
                width: byId.get(member.assetId)?.width ?? null,
                height: byId.get(member.assetId)?.height ?? null,
                note: member.note ?? null,
              })),
              plan,
            }),
          };
        }

        if (action === "update") {
          if (!Number.isInteger(args.revision))
            throw Error("写入前先 list，传入返回的 revision");
          // members 是整组替换，写入前必须确认每个 assetId 真实存在，否则留下死引用。
          if (Array.isArray(args.members)) {
            const { catalog } = await loadCastCatalog(dir, config);
            const known = new Set(catalog.map((item) => item.id));
            const missing = args.members
              .map((member: any) => String(member?.assetId ?? ""))
              .filter((id: string) => !known.has(id));
            if (missing.length)
              throw Error(
                `members 里有不存在的资源：${missing.map((id) => id.slice(0, 8)).join("、")}；先 qwen_image_resources 核对`,
              );
          }
          const updated = await mutateCastBook(dir, (book) => {
            if (book.revision !== args.revision)
              throw Error("分组已在其他地方更新，请重新 list 后重试");
            const current = findOrThrow(book.groups, String(args.name ?? ""));
            const next = castGroup(
              {
                id: current.id,
                label: args.label ?? current.label,
                aliases: args.aliases ?? current.aliases,
                note: args.note ?? current.note,
                members: args.members ?? current.members,
                prompt: mergePrompt(current.prompt, args.prompt),
                loras: args.loras ?? current.loras,
                size: args.size ?? current.size,
              },
              current.id,
            );
            assertUnique(book.groups, next, current.id);
            book.groups[book.groups.indexOf(current)] = next;
            return next;
          });
          return { result: JSON.stringify({ revision: await revisionOf(dir), updated: summary(updated) }) };
        }

        if (action === "delete") {
          if (!Number.isInteger(args.revision))
            throw Error("删除前先 list，传入返回的 revision");
          if (args.confirm !== true)
            throw Error("删除分组需要 confirm: true；请先 show 确认 name 是要删的那一个");
          const removed = await mutateCastBook(dir, (book) => {
            if (book.revision !== args.revision)
              throw Error("分组已在其他地方更新，请重新 list 后重试");
            const group = findOrThrow(book.groups, String(args.name ?? ""));
            book.groups = book.groups.filter((item) => item !== group);
            return group;
          });
          return {
            result: JSON.stringify({
              deleted: { id: removed.id, label: removed.label },
              note: "只删除分组，资源库里的图片原样保留。",
            }),
          };
        }

        if (action === "add") {
          const role = String(args.role ?? args.slot ?? "");
          if (!(CAST_ROLES as readonly string[]).includes(role))
            throw Error(`role 只能是 ${CAST_ROLES.join(" / ")}`);
          const ids: string[] = Array.isArray(args.asset_ids) ? args.asset_ids.map(String) : [];
          if (!ids.length) throw Error("asset_ids 不能为空");
          if (ids.some((id) => !/^[a-f0-9]{32}$/.test(id)))
            throw Error("asset_ids 需要 32 位资源 id（先用 qwen_image_resources 查真实 id）");
          const { catalog } = await loadCastCatalog(dir, config);
          const known = new Set(catalog.map((item) => item.id));
          const missing = ids.filter((id) => !known.has(id));
          if (missing.length)
            throw Error(`资源不存在：${missing.map((id) => id.slice(0, 8)).join("、")}；先 qwen_image_resources 核对`);
          const group = await mutateCastBook(dir, (book) => {
            if (args.revision !== undefined && book.revision !== args.revision)
              throw Error("分组已在其他地方更新，请重新 list 后重试");
            const target = findOrThrow(book.groups, String(args.name ?? ""));
            const existing = new Set(target.members.map((member) => member.assetId));
            let rank = Number.isInteger(args.rank) ? Number(args.rank) : undefined;
            for (const assetId of ids) {
              if (existing.has(assetId)) continue;
              const sameRole = target.members.filter((member) => member.role === role);
              const nextRank =
                rank ?? sameRole.reduce((max, member) => Math.max(max, member.rank), 0) + 1;
              const tags = Array.isArray(args.tags)
                ? args.tags.map((t: unknown) => String(t).trim()).filter(Boolean).slice(0, 12)
                : [];
              target.members.push({
                assetId,
                role: role as CastRole,
                rank: nextRank,
                ...(tags.length ? { tags } : {}),
                ...(args.member_note ? { note: String(args.member_note).slice(0, 120) } : {}),
              });
              existing.add(assetId);
              if (rank !== undefined) rank += 1;
            }
            target.updatedAt = new Date().toISOString();
            return target;
          });
          return {
            result: JSON.stringify({
              revision: await revisionOf(dir),
              group: summary(group),
              note: "已加入分组。resolve 会按 pose → face → body → outfit → style → scene 的顺序排图序。",
            }),
          };
        }

        if (action === "remove") {
          const ids: string[] = Array.isArray(args.asset_ids) ? args.asset_ids.map(String) : [];
          if (!ids.length) throw Error("asset_ids 不能为空");
          const group = await mutateCastBook(dir, (book) => {
            if (args.revision !== undefined && book.revision !== args.revision)
              throw Error("分组已在其他地方更新，请重新 list 后重试");
            const target = findOrThrow(book.groups, String(args.name ?? ""));
            const before = target.members.length;
            target.members = target.members.filter((member) => !ids.includes(member.assetId));
            if (target.members.length === before)
              throw Error("这些资源不在该分组里");
            target.updatedAt = new Date().toISOString();
            return target;
          });
          return {
            result: JSON.stringify({
              revision: await revisionOf(dir),
              group: summary(group),
              note: "只解除引用，图片仍在资源库。",
            }),
          };
        }

        throw Error("动作无效");
      },
    }),
  );
}

async function revisionOf(dir: string) {
  const { readCastBook } = await import("./cast.js");
  return (await readCastBook(dir)).revision;
}
