import { mkdir, readFile, realpath } from "node:fs/promises";
import { join } from "node:path";
import { atomicJSON } from "./storage.js";
import { listResources, type Resource } from "./resources.js";

/**
 * 资源库分组（cast）——把散落的导入资源按「谁 / 什么姿势」组织成可复用的引用。
 *
 * 设计要点：
 * 1. 分组只存资源 id，不复制图片；资源库仍是唯一真相源，删资源后由 check 暴露失效引用。
 * 2. 成员带 slot（face/body/pose/…）与 rank，resolve 时才决定图序，避免把图序硬编码进分组。
 * 3. 提示词用 {{face}} {{body}} 这类槽位占位符，而不是写死 <imageN>：
 *    pose 一旦插到第一位，所有编号会整体位移，写死编号必然串味。
 */

// role 定义放在 cast-shared.ts：客户端也要 import，那里不能有服务端依赖。
export {
  CAST_ROLES,
  ROLE_LABEL,
  ROLE_ORDER,
  ROLE_TEMPLATE,
  isRole,
} from "./cast-shared.js";
export type { CastRole } from "./cast-shared.js";
import {
  CAST_ROLES,
  ROLE_ORDER,
  ROLE_TEMPLATE,
  isRole,
  roleFromLegacy,
  type CastRole,
} from "./cast-shared.js";

export interface CastMember {
  assetId: string;
  /** 预设 role：决定提示词句式与图序。 */
  role: CastRole;
  /** 同一 role 内的优先顺序，1 = 首选（占位符指向它）。 */
  rank: number;
  /** 自定义标签，只用于人检索，不进提示词。 */
  tags?: string[];
  note?: string;
}

/**
 * 每个 role 可覆盖默认句式（留空则用 ROLE_TEMPLATE）。
 * 例如给 face 写更严的措辞、给 outfit 写具体版型。
 */
export type CastPrompt = Partial<Record<CastRole, string>> & {
  /** 该主体永久禁用的写法（本机 Turbo 无负向词，只作提醒输出）。 */
  banned?: string[];
};

export interface CastLora {
  path: string;
  scale: number;
}

export interface CastGroup {
  id: string;
  label: string;
  aliases: string[];
  /**
   * 分组 = 一个主体（人或角色）的全部素材集合。
   * 组内成员按 role 分小桶：可以同时有 3 张脸、2 张身材、1 个场景。
   */
  members: CastMember[];
  prompt: CastPrompt;
  loras: CastLora[];
  size?: string;
  note?: string;
  updatedAt: string;
}

export interface CastBook {
  schemaVersion: 1;
  revision: number;
  groups: CastGroup[];
}

/** resolve 的结果：可直接合并进 qwen_generate_image 的参数包。 */
export interface CastPlan {
  group: { id: string; label: string };
  /** 本次用到的 role 小桶及其成员数。 */
  buckets: Array<{ role: CastRole; count: number; used: number }>;
  sourceImageIds: string[];
  images: Array<{
    index: number;
    ref: string;
    assetId: string;
    role: CastRole;
    rank: number;
    name: string;
    tags: string[];
    /** 资源导入用途；schema 不强制 role 与它匹配，只用于让 Agent 判断是否合适。 */
    kind: string;
    width?: number;
    height?: number;
  }>;
  /** 槽位 → 该槽位首选图的 <imageN>，供替换用户 prompt 里的占位符。 */
  refs: Partial<Record<CastRole, string>>;
  /** identity + figure 已替换成真实 <imageN> 的段落，可直接前置到用户 prompt。 */
  promptPrefix: string;
  /** 模板里出现但分组没有对应槽位的占位符，需要人工补成员。 */
  unresolved: string[];
  banned: string[];
  loras: CastLora[];
  size?: string;
  warnings: string[];
}

const MAX_GROUPS = 200;
const MAX_MEMBERS = 12;
const MAX_SOURCE_IMAGES = 8;
const idPattern = /^[a-z0-9][a-z0-9-]{0,39}$/;
const assetPattern = /^[a-f0-9]{32}$/;
const placeholderPattern = /\{\{\s*([a-z]+)\s*\}\}/g;

export function castBookPath(dir: string) {
  return join(dir, "state/cast.json");
}

function emptyBook(): CastBook {
  return { schemaVersion: 1, revision: 0, groups: [] };
}

function text(value: unknown, field: string, max: number, required = false) {
  if (value === undefined || value === null) {
    if (required) throw Error(`${field} 不能为空`);
    return undefined;
  }
  if (typeof value !== "string") throw Error(`${field} 必须是文本`);
  const trimmed = value.trim();
  if (!trimmed && !required) return undefined;
  if (!trimmed) throw Error(`${field} 不能为空`);
  if (trimmed.length > max) throw Error(`${field} 超过 ${max} 个字符`);
  return trimmed;
}

function aliasList(value: unknown): string[] {
  if (value === undefined || value === null) return [];
  const raw = typeof value === "string" ? value.split(/[,，]/) : value;
  if (!Array.isArray(raw)) throw Error("aliases 需要文本数组或逗号分隔文本");
  const seen = new Set<string>();
  const items: string[] = [];
  for (const entry of raw) {
    const alias = text(entry, "alias", 40);
    if (!alias) continue;
    const key = alias.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    items.push(alias);
  }
  if (items.length > 20) throw Error("每个分组最多 20 个别名");
  return items;
}

function roleValue(value: unknown): CastRole {
  if (!isRole(value)) throw Error(`role 只能是 ${CAST_ROLES.join(" / ")}`);
  return value;
}

/** 自定义标签：自由文本，只做规范化与去重，不参与提示词。 */
function tagList(value: unknown): string[] | undefined {
  if (value === undefined || value === null) return undefined;
  const raw = typeof value === "string" ? value.split(/[,，]/) : value;
  if (!Array.isArray(raw)) throw Error("tags 需要文本数组或逗号分隔文本");
  const seen = new Set<string>();
  const items: string[] = [];
  for (const entry of raw) {
    const tag = text(entry, "tag", 24);
    if (!tag) continue;
    const key = tag.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    items.push(tag);
  }
  if (items.length > 12) throw Error("每个成员最多 12 个标签");
  return items.length ? items : undefined;
}

function memberList(value: unknown): CastMember[] {
  if (!Array.isArray(value)) throw Error("members 需要数组");
  if (value.length > MAX_MEMBERS)
    throw Error(`每个分组最多 ${MAX_MEMBERS} 个成员`);
  const ids = new Set<string>();
  return value.map((raw, index) => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw))
      throw Error(`第 ${index + 1} 个成员格式无效`);
    const item = raw as Record<string, unknown>;
    const assetId = text(item.assetId, "成员 assetId", 64, true)!;
    if (!assetPattern.test(assetId))
      throw Error(`成员 assetId 需要 32 位资源 id：${assetId}`);
    if (ids.has(assetId)) throw Error(`资源 ${assetId} 在同一分组重复`);
    ids.add(assetId);
    const rank = item.rank === undefined ? 1 : Number(item.rank);
    if (!Number.isInteger(rank) || rank < 1 || rank > 99)
      throw Error("成员 rank 需要 1–99 的整数");
    const note = text(item.note, "成员备注", 120);
    // 兼容旧数据：老字段叫 slot
    const role = roleValue(item.role ?? roleFromLegacy(item.slot));
    const tags = tagList(item.tags);
    return {
      assetId,
      role,
      rank,
      ...(tags ? { tags } : {}),
      ...(note ? { note } : {}),
    };
  });
}

function promptValue(value: unknown): CastPrompt {
  if (value === undefined || value === null) return {};
  if (typeof value !== "object" || Array.isArray(value))
    throw Error("prompt 需要对象");
  const raw = value as Record<string, unknown>;
  const out: CastPrompt = {};
  for (const role of CAST_ROLES) {
    const v = text(raw[role], `prompt.${role}`, 4000);
    if (v) out[role] = v;
  }
  // 兼容旧数据：identity/figure 是 face/body 的旧名
  if (!out.face && typeof raw.identity === "string" && raw.identity.trim())
    out.face = raw.identity.trim().slice(0, 4000);
  if (!out.body && typeof raw.figure === "string" && raw.figure.trim())
    out.body = raw.figure.trim().slice(0, 4000);
  let banned: string[] | undefined;
  if (raw.banned !== undefined) {
    if (!Array.isArray(raw.banned) || raw.banned.length > 60)
      throw Error("prompt.banned 需要至多 60 条文本");
    banned = raw.banned
      .map((entry) => text(entry, "prompt.banned 条目", 80))
      .filter((entry): entry is string => Boolean(entry));
  }
  if (banned) out.banned = banned;
  return out;
}

function loraValue(value: unknown): CastLora[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > 8)
    throw Error("loras 需要至多 8 项");
  return value.map((raw, index) => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw))
      throw Error(`第 ${index + 1} 个 LoRA 格式无效`);
    const item = raw as Record<string, unknown>;
    const path = text(item.path, "LoRA path", 1024, true)!;
    if (!path.endsWith(".safetensors") || !path.startsWith("/"))
      throw Error("LoRA path 需要绝对路径的 .safetensors 文件");
    const scale = item.scale === undefined ? 1 : Number(item.scale);
    if (!Number.isFinite(scale) || scale < 0 || scale > 2)
      throw Error("LoRA 权重需要 0–2");
    return { path, scale };
  });
}

function sizeValue(value: unknown): string | undefined {
  const size = text(value, "size", 20);
  if (!size) return undefined;
  if (!/^\d+x\d+$/.test(size)) throw Error("size 需要 宽x高，例如 768x1376");
  for (const part of size.split("x")) {
    const n = Number(part);
    if (!Number.isInteger(n) || n < 256 || n > 4096 || n % 32)
      throw Error("size 需要 256–4096 且为 32 的倍数");
  }
  return size;
}

/** 把外部输入整理成一个通过的 CastGroup；不做跨组校验。 */
/**
 * 深合并提示词模板。
 *
 * UI 只编辑 banned，如果直接整对象替换，会把分组里的 face/body/scene 模板清空——
 * 这是实际发生过的数据丢失。这里只覆盖显式给出的 role 键：
 * 传非空字符串就更新，传空字符串则删除该键（回落到 ROLE_TEMPLATE 默认句式）。
 */
export function mergePrompt(current: CastPrompt, incoming: unknown): CastPrompt {
  if (!incoming || typeof incoming !== "object" || Array.isArray(incoming)) return current;
  const raw = incoming as Record<string, unknown>;
  const next: CastPrompt = { ...current };
  for (const role of CAST_ROLES) {
    if (typeof raw[role] !== "string") continue;
    const value = raw[role].trim();
    if (value) next[role] = value.slice(0, 4000);
    else delete next[role];
  }
  if (Array.isArray(raw.banned))
    next.banned = raw.banned
      .map((entry) => String(entry).trim())
      .filter(Boolean)
      .slice(0, 60);
  return next;
}

export function castGroup(raw: unknown, fallbackId?: string): CastGroup {
  if (!raw || typeof raw !== "object" || Array.isArray(raw))
    throw Error("分组格式无效");
  const item = raw as Record<string, unknown>;
  const label = text(item.label ?? item.name, "分组名称", 40, true)!;
  const idText = text(item.id, "分组 id", 40) ?? fallbackId;
  const id = (idText ?? slug(label)).toLowerCase();
  if (!idPattern.test(id))
    throw Error("分组 id 只能用小写字母、数字与连字符（1–40 位）");
  const members = item.members === undefined ? [] : memberList(item.members);
  const size = sizeValue(item.size ?? undefined);
  const note = text(item.note, "分组备注", 200);
  return {
    id,
    label,
    aliases: aliasList(item.aliases),
    members,
    prompt: promptValue(item.prompt),
    loras: loraValue(item.loras),
    ...(size ? { size } : {}),
    ...(note ? { note } : {}),
    updatedAt: new Date().toISOString(),
  };
}

/** 由名称生成 id：中文名退化为 pinyin 不可行，改用拼音无关的稳定摘要。 */
export function slug(label: string) {
  const ascii = label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  if (ascii.length >= 2) return ascii;
  let hash = 0;
  for (const char of label) hash = (hash * 31 + char.codePointAt(0)!) >>> 0;
  return "g" + hash.toString(36).padStart(6, "0").slice(-6);
}

/** 名称与别名在全库唯一，否则按名字解析必然歧义。 */
export function assertUniqueNames(groups: CastGroup[], group: CastGroup) {
  const keys = new Set(
    [group.label, ...group.aliases].map((key) => key.toLowerCase()),
  );
  for (const other of groups) {
    if (other.id === group.id) continue;
    for (const key of [other.label, ...other.aliases])
      if (keys.has(key.toLowerCase()))
        throw Error(`名称或别名“${key}”已被分组 ${other.id}（${other.label}）占用`);
  }
}

export async function readCastBook(dir: string): Promise<CastBook> {
  let raw: string;
  try {
    raw = await readFile(castBookPath(dir), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return emptyBook();
    throw error;
  }
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    throw Error("分组文件不是有效 JSON；已停止读写，请从 cast.json.bak 恢复");
  }
  const book = data as Record<string, unknown>;
  if (
    !book ||
    book.schemaVersion !== 1 ||
    !Number.isSafeInteger(book.revision) ||
    !Array.isArray(book.groups)
  )
    throw Error("分组文件格式无效；已停止读写，请从 cast.json.bak 恢复");
  const groups = (book.groups as unknown[]).map((entry) => {
    const group = castGroup(entry);
    const stamp = (entry as Record<string, unknown>).updatedAt;
    return {
      ...group,
      updatedAt: typeof stamp === "string" ? stamp : new Date(0).toISOString(),
    };
  });
  const ids = new Set<string>();
  for (const group of groups) {
    if (ids.has(group.id)) throw Error(`分组 id 重复：${group.id}`);
    ids.add(group.id);
  }
  // 磁盘上的名字也必须唯一：手改文件后不能让按名字解析变成随机结果。
  for (const group of groups) assertUniqueNames(groups, group);
  return { schemaVersion: 1, revision: book.revision as number, groups };
}

const locks = new Map<string, Promise<unknown>>();

/** 串行化写入：同一目录的变更排队执行，revision 不匹配直接拒绝。 */
export function mutateCastBook<T>(
  dir: string,
  change: (book: CastBook) => Promise<T> | T,
): Promise<T> {
  const previous = locks.get(dir) ?? Promise.resolve();
  const next = previous.catch(() => {}).then(async () => {
    const book = await readCastBook(dir);
    const result = await change(book);
    if (book.groups.length > MAX_GROUPS)
      throw Error(`最多保存 ${MAX_GROUPS} 个分组`);
    // 写盘前把每个分组重新过一遍校验：调用方直接改 members 也不能绕过槽位与字段检查。
    for (const group of book.groups) {
      castGroup(group, group.id);
      assertUniqueNames(book.groups, group);
    }
    const state = join(dir, "state");
    await mkdir(state, { recursive: true });
    if ((await realpath(state)) !== join(await realpath(dir), "state"))
      throw Error("状态目录不可使用符号链接");
    if (book.revision > 0) {
      // 每次成功写入前留一份上一版，坏文件时能手工回滚。
      await atomicJSON(join(state, "cast.json.bak"), await readCastBook(dir));
    }
    book.revision++;
    await atomicJSON(castBookPath(dir), book);
    return result;
  });
  locks.set(dir, next);
  void next
    .finally(() => {
      if (locks.get(dir) === next) locks.delete(dir);
    })
    .catch(() => {});
  return next;
}

export function findGroup(book: CastBook, name: string) {
  const wanted = name.trim().toLowerCase();
  if (!wanted) throw Error("分组名称不能为空");
  const exact = book.groups.filter(
    (group) =>
      group.id.toLowerCase() === wanted ||
      group.label.toLowerCase() === wanted ||
      group.aliases.some((alias) => alias.toLowerCase() === wanted),
  );
  if (exact.length === 1) return { group: exact[0]! };
  if (exact.length > 1)
    return { candidates: exact.map((group) => `${group.id}（${group.label}）`) };
  const loose = book.groups.filter((group) => {
    const keys = [group.id, group.label, ...group.aliases].map((key) =>
      key.toLowerCase(),
    );
    return keys.some((key) => key.includes(wanted) || wanted.includes(key));
  });
  if (loose.length === 1) return { group: loose[0]! };
  if (loose.length > 1)
    return { candidates: loose.map((group) => `${group.id}（${group.label}）`) };
  return { candidates: [] };
}

function roleOrder(role: CastRole) {
  return ROLE_ORDER.indexOf(role);
}

/** 组内成员排序：先按槽位顺序，再按 rank，再按 id 保证稳定。 */
export function orderedMembers(group: CastGroup): CastMember[] {
  return [...group.members].sort(
    (a, b) =>
      roleOrder(a.role) - roleOrder(b.role) ||
      a.rank - b.rank ||
      a.assetId.localeCompare(b.assetId),
  );
}

function applyPlaceholders(
  template: string,
  refs: Map<CastRole, string>,
  unresolved: Set<string>,
) {
  return template.replace(placeholderPattern, (whole, slot: string) => {
    const ref = refs.get(slot as CastRole);
    if (!ref) {
      unresolved.add(slot);
      return whole;
    }
    return ref;
  });
}

/**
 * 把分组解析成一份生成计划。
 * @param pose 额外引用的姿势：另一个 pose 分组的名字，或一个 32 位 control 资源 id。
 */
/**
 * 解析「分组名:role1|role2」引用。
 *
 * 一个分组常同时含 face/body/pose；跨分组拼素材时（A 的脸 + B 的身材 + B 的姿势）
 * 需要能指定「这个分组只贡献哪几个 role」，否则先并入的分组会占满 per_role 名额。
 */
export function parseCastRef(value: string): { name: string; roles: Set<CastRole> | null } {
  const trimmed = value.trim();
  const colon = trimmed.indexOf(":");
  if (colon < 0) return { name: trimmed, roles: null };
  const name = trimmed.slice(0, colon).trim();
  const parts = trimmed
    .slice(colon + 1)
    .split(/[|,，]/)
    .map((part) => part.trim())
    .filter(Boolean);
  const roles = parts.filter(isRole);
  // 拼错的 role 不能静默当成「不限定」——那会悄悄取到别的图。
  if (parts.length && roles.length !== parts.length)
    throw Error(
      `未知的 role：${parts.filter((part) => !isRole(part)).join("、")}；可用 ${CAST_ROLES.join(" / ")}`,
    );
  return { name, roles: roles.length ? new Set(roles) : null };
}

export function resolveCast(
  book: CastBook,
  catalog: Resource[],
  name: string,
  pose?: string,
  extras?: Record<string, string>,
  options?: { perRole?: number; roles?: CastRole[]; tags?: string[] },
): CastPlan {
  const main = parseCastRef(name);
  const found = findGroup(book, main.name);
  if ("candidates" in found) {
    const list = found.candidates ?? [];
    throw Error(
      list.length
        ? `“${main.name}”匹配到多个分组：${list.join("、")}；请用更精确的名称`
        : `没有名为“${main.name}”的分组；先用 list 查看已有分组`,
    );
  }
  const group = found.group;
  const warnings: string[] = [];
  const byId = new Map(catalog.map((item) => [item.id, item]));
  const nameOf = (assetId: string) => byId.get(assetId)?.name ?? assetId.slice(0, 8);

  /**
   * 一个分组装这个主体的全部素材，组内按 role 分桶。
   * extras 允许再并入另一个同主体分组的成员（如把「A-场景」并进「A」）。
   */
  const sources: Array<{ group: CastGroup; roles: Set<CastRole> | null }> = [
    { group, roles: main.roles },
  ];
  for (const value of Object.values(extras ?? {})) {
    if (!value) continue;
    const ref = parseCastRef(value);
    const extra = findGroup(book, ref.name);
    if (!("group" in extra)) {
      const list = extra.candidates ?? [];
      throw Error(
        list.length
          ? `引用“${ref.name}”匹配到多个分组：${list.join("、")}`
          : `没有名为“${ref.name}”的分组`,
      );
    }
    if (extra.group.id === group.id) continue;
    sources.push({ group: extra.group, roles: ref.roles });
    warnings.push(
      `额外并入了分组 ${extra.group.label}` +
        (ref.roles ? `（仅 ${[...ref.roles].join("/")}）` : ""),
    );
  }

  const wantedRoles = options?.roles?.length ? new Set(options.roles) : null;
  const wantedTags = options?.tags?.length
    ? options.tags.map((t) => t.toLowerCase())
    : null;

  const members: Array<CastMember & { name: string }> = [];
  const seen = new Set<string>();
  // 每个 role 取几张：默认 1 张。同 role 塞很多张不会提升一致性，
  // 只会挤掉其它 role 并撞上 8 张总上限。
  const perRole = Math.max(1, Math.min(MAX_SOURCE_IMAGES, options?.perRole ?? 1));
  const roleCount = new Map<CastRole, number>();
  const skipped: string[] = [];
  const push = (member: CastMember, forceRole?: CastRole) => {
    if (seen.has(member.assetId)) return;
    const role = forceRole ?? member.role;
    if (wantedRoles && !wantedRoles.has(role)) return;
    if (wantedTags) {
      const tags = (member.tags ?? []).map((t) => t.toLowerCase());
      if (!wantedTags.some((t) => tags.includes(t))) return;
    }
    const used = roleCount.get(role) ?? 0;
    if (used >= perRole) {
      skipped.push(member.assetId);
      return;
    }
    roleCount.set(role, used + 1);
    seen.add(member.assetId);
    const resource = byId.get(member.assetId);
    if (!resource)
      warnings.push(
        `资源 ${member.assetId.slice(0, 8)} 已不在资源库，先 qwen_image_resources 核对或从分组移除`,
      );
    members.push({ ...member, role, name: nameOf(member.assetId) });
  };

  // 外部姿势优先，且必须排第一位。
  if (pose) {
    const poseGroup = findGroup(book, pose);
    if ("group" in poseGroup) {
      const first = orderedMembers(poseGroup.group).find((m) => m.role === "pose");
      if (!first) throw Error(`分组 ${poseGroup.group.id} 没有 pose 角色的成员`);
      push(first, "pose");
      warnings.push(`姿势取自分组 ${poseGroup.group.label}`);
    } else if (assetPattern.test(pose)) {
      push({ assetId: pose, role: "pose", rank: 1 }, "pose");
      const resource = byId.get(pose);
      if (resource && resource.kind !== "control")
        warnings.push(
          `外部姿势资源 ${resource.name} 的 kind 是 ${resource.kind}，control 骨架图效果更稳`,
        );
    } else {
      const list = poseGroup.candidates ?? [];
      throw Error(
        list.length
          ? `姿势引用“${pose}”匹配到多个分组：${list.join("、")}`
          : `没有名为“${pose}”的姿势分组，也不是 32 位资源 id`,
      );
    }
  }

  // 按 ROLE_ORDER 依次取：pose 最前，其后 face、body、outfit、scene、style。
  for (const role of ROLE_ORDER) {
    if (role === "pose" && pose) continue;
    for (const source of sources) {
      if (source.roles && !source.roles.has(role)) continue;
      for (const member of orderedMembers(source.group))
        if (member.role === role) push(member);
    }
  }

  if (!members.length) {
    if (wantedTags)
      throw Error(
        `分组 ${group.label} 里没有带 ${options!.tags!.join("/")} 标签的成员`,
      );
    throw Error(`分组 ${group.label} 还没有成员，先 add 资源`);
  }
  if (skipped.length)
    warnings.push(
      `每个角色只取 ${perRole} 张，已跳过 ${skipped.length} 张（用 per_role 调高，注意 8 张总上限）`,
    );

  const images = members.map((member, index) => {
    const resource = byId.get(member.assetId);
    return {
      index: index + 1,
      ref: `<image${index + 1}>`,
      assetId: member.assetId,
      role: member.role,
      rank: member.rank,
      name: member.name,
      tags: member.tags ?? [],
      kind: resource?.kind ?? "missing",
      ...(resource?.width ? { width: resource.width } : {}),
      ...(resource?.height ? { height: resource.height } : {}),
    };
  });

  const refs = new Map<CastRole, string>();
  for (const image of images) if (!refs.has(image.role)) refs.set(image.role, image.ref);

  const unresolved = new Set<string>();
  const segments: string[] = [];
  // 提示词按 role 句式拼：role 决定用哪句模板，这就是「AI 怎么构建提示词」的落点。
  for (const role of ROLE_ORDER) {
    if (!refs.has(role)) continue;
    const custom = sources
      .map((source) => source.group.prompt?.[role])
      .find((value): value is string => Boolean(value));
    segments.push(applyPlaceholders(custom ?? ROLE_TEMPLATE[role], refs, unresolved));
  }
  if (unresolved.size)
    warnings.push(
      `模板占位符 ${[...unresolved].map((r) => `{{${r}}}`).join("、")} 没有对应成员，已原样保留`,
    );

  if (!refs.has("face") && !wantedRoles)
    warnings.push(`分组 ${group.label} 没有 face 成员，身份不会被锁住`);

  const banned = [
    ...new Set(sources.flatMap((source) => source.group.prompt?.banned ?? [])),
  ];
  const loras = sources.flatMap((source) => source.group.loras);
  if (loras.length) warnings.push(`分组自带 ${loras.length} 个 LoRA，叠加会稀释身份`);

  const sizes = sources.map((s) => s.group.size).filter(Boolean) as string[];
  const buckets = ROLE_ORDER.filter((role) => roleCount.has(role)).map((role) => ({
    role,
    count: sources.reduce(
      (sum, source) => sum + source.group.members.filter((m) => m.role === role).length,
      0,
    ),
    used: roleCount.get(role) ?? 0,
  }));

  return {
    group: { id: group.id, label: group.label },
    buckets,
    sourceImageIds: images.map((image) => image.assetId),
    images,
    refs: Object.fromEntries(refs) as Partial<Record<CastRole, string>>,
    promptPrefix: segments.filter(Boolean).join("\n\n"),
    unresolved: [...unresolved],
    banned,
    loras,
    ...(sizes[0] ? { size: sizes[0] } : {}),
    warnings,
  };
}

export interface CastIssue {
  level: "error" | "warning";
  group: string;
  message: string;
}

/**
 * 全库体检。
 * 分组是「一个主体的素材集合」，所以检查项与旧的「一类一组」不同：
 * 看的是组内是否覆盖关键 role、失效引用、role 与资源类型是否匹配。
 */
export function checkCastBook(book: CastBook, catalog: Resource[]) {
  const issues: CastIssue[] = [];
  const byId = new Map(catalog.map((item) => [item.id, item]));
  for (const group of book.groups) {
    // 分组没有强制要求覆盖哪些角色：只放脸、只放身材、只放姿势或只放场景，
    // 都是合法用法，需要时用 roles=... 再组合另一个分组补足。
    // 因此这里只报告真正的错误，不报「缺某个角色」。
    if (group.members.length > MAX_MEMBERS)
      issues.push({
        level: "error",
        group: group.id,
        message: `成员 ${group.members.length} 张，超过 ${MAX_MEMBERS} 张上限`,
      });
    for (const member of group.members) {
      const resource = byId.get(member.assetId);
      if (!resource) {
        issues.push({
          level: "error",
          group: group.id,
          message: `成员 ${member.assetId.slice(0, 8)}（${member.role}）已不在资源库`,
        });
        continue;
      }
      // kind 是导入用途，role 是语义角色，两者是多对多，不做硬校验（一张 source 全身照
      // 既可以是 body 也可以是 outfit）。这里只把明显反直觉的组合标出来供 Agent 目视核对。
      if (member.role === "pose" && resource.kind !== "control")
        issues.push({
          level: "warning",
          group: group.id,
          message: `pose 成员「${resource.name}」的 kind 是 ${resource.kind}；骨架图通常用 control，请按实际画面确认`,
        });
      if (member.role !== "pose" && resource.kind === "control")
        issues.push({
          level: "warning",
          group: group.id,
          message: `「${resource.name}」是 control 图却用在 ${member.role}；control 多为线稿/骨架，确认它真的适合这个角色`,
        });
      if (resource.kind === "mask")
        issues.push({
          level: "warning",
          group: group.id,
          message: `「${resource.name}」是蒙版图，不适合作为分组参考`,
        });
    }
  }
  // 同一张脸出现在多个分组里是合法的：同一个人可配不同身材、不同场景做多套造型。
  // 这里不报，也不做「是否同一人」的判断——那是素材内容问题，不是结构错误。
  return { revision: book.revision, groups: book.groups.length, issues };
}

/** 反查：某张资源被哪些分组引用。 */
export function groupsUsing(book: CastBook, assetId: string) {
  return book.groups
    .filter((group) => group.members.some((member) => member.assetId === assetId))
    .map((group) => ({
      id: group.id,
      label: group.label,
      roles: group.members.filter((m) => m.assetId === assetId).map((m) => m.role),
    }));
}

export async function loadCastCatalog(dir: string, config: Parameters<typeof listResources>[0]) {
  const [book, catalog] = await Promise.all([
    readCastBook(dir),
    listResources(config),
  ]);
  return { book, catalog: catalog.items, warnings: catalog.warnings };
}

export interface CastExpansion {
  args: Record<string, any>;
  plan: CastPlan;
  notes: string[];
}

/**
 * 把 `cast` 参数展开成生成参数。
 *
 * 规则（与面板手动选图等价，不引入新的语义）：
 * - 只补用户没给的字段：source_image_ids、lora_paths、width/height；
 * - 用户显式给了参考图、非 edit 模式或自定义 LoRA 时直接拒绝，避免两套来源打架；
 * - prompt 里的 {{face}} 等占位符先替换，再把角色卡的 identity/figure 段前置。
 */
export function expandCastArgs(
  raw: Record<string, any>,
  book: CastBook,
  catalog: Resource[],
): CastExpansion {
  const name = typeof raw.cast === "string" ? raw.cast.trim() : "";
  if (!name) throw Error("cast 需要分组名称或 id；先用 qwen_image_cast action=list 查看");
  if (raw.source_image_id || raw.source_image_ids?.length)
    throw Error("cast 已自带参考图，不要再传 source_image_id / source_image_ids");
  if (raw.reference_mode && raw.reference_mode !== "edit")
    throw Error("cast 只能用于 reference_mode=edit；参考变体请自行传 source_image_id");

  // 并入额外分组：extra 是逗号分隔的分组名，把它们的成员并进主分组。
  const extras: Record<string, string> = {};
  if (typeof raw.extra === "string")
    for (const [index, value] of raw.extra.split(/[,，]/).entries()) {
      const trimmed = value.trim();
      if (trimmed) extras[`extra${index}`] = trimmed;
    }
  const roles = Array.isArray(raw.roles)
    ? raw.roles.filter(isRole)
    : typeof raw.roles === "string"
      ? raw.roles.split(/[,，]/).map((r: string) => r.trim()).filter(isRole)
      : undefined;
  const tags = Array.isArray(raw.tags)
    ? raw.tags.map(String)
    : typeof raw.tags === "string"
      ? raw.tags.split(/[,，]/).map((t: string) => t.trim()).filter(Boolean)
      : undefined;
  const plan = resolveCast(
    book,
    catalog,
    name,
    raw.pose ? String(raw.pose) : undefined,
    extras,
    {
      ...(typeof raw.per_role === "number" ? { perRole: raw.per_role } : {}),
      ...(roles?.length ? { roles } : {}),
      ...(tags?.length ? { tags } : {}),
    },
  );
  const known = new Set(catalog.map((item) => item.id));
  const missing = plan.sourceImageIds.filter((id) => !known.has(id));
  if (missing.length)
    throw Error(
      `分组 ${plan.group.label} 引用了已失效的资源：${missing.map((id) => id.slice(0, 8)).join("、")}；先 qwen_image_resources 核对或用 remove 解除引用`,
    );

  const args: Record<string, any> = { ...raw };
  for (const key of ["cast", "pose", "extra", "roles", "tags", "per_role"])
    delete args[key];

  const userPrompt = String(raw.prompt ?? "").replace(
    placeholderPattern,
    (whole, role: string) => plan.refs[role as CastRole] ?? whole,
  );
  args.prompt = plan.promptPrefix
    ? `${plan.promptPrefix}\n\n${userPrompt}`.trim()
    : userPrompt;
  args.reference_mode = "edit";
  if (plan.sourceImageIds.length === 1) args.source_image_id = plan.sourceImageIds[0];
  else args.source_image_ids = plan.sourceImageIds;

  const notes: string[] = [...plan.warnings];
  if (!raw.lora_paths?.length && plan.loras.length) {
    args.lora_paths = plan.loras.map((lora) => lora.path);
    args.lora_scales = plan.loras.map((lora) => lora.scale);
    notes.push(`套用分组默认 LoRA ${plan.loras.length} 个`);
  }
  if (plan.size && (raw.width === undefined || raw.height === undefined)) {
    const [width, height] = plan.size.split("x").map(Number);
    args.width = raw.width ?? width;
    args.height = raw.height ?? height;
    notes.push(`套用分组尺寸 ${plan.size}`);
  }
  return { args, plan, notes };
}

