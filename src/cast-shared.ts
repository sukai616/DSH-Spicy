/**
 * 分组常量：客户端与服务端共用，**只放纯数据**。
 *
 * 这个文件被 `client/cast-manager.tsx` 直接 import，所以绝不能出现
 * `node:fs` / `node:path` / `node:crypto` 之类服务端依赖——一旦引入，
 * 打包器会把整个服务端模块卷进浏览器 bundle，客户端加载即失败。
 */

/**
 * 角色（role）= 预设闭集，**决定 AI 怎么用这张图**。
 *
 * 为什么必须闭集：每个 role 对应提示词里不同的语法位置与模型不同的行为
 * （脸要 "match exactly"，身材要 "copy proportions"，场景要 "background per"）。
 * 开放自定义会让 AI 无法判断该用哪套句式。
 *
 * 用户可在此之上加自由 tag（「左脸特写」「纹身」），tag 只用于人检索，不进提示词。
 */
export const CAST_ROLES = [
  "pose",
  "face",
  "body",
  "outfit",
  "scene",
  "style",
] as const;
export type CastRole = (typeof CAST_ROLES)[number];

export const ROLE_LABEL: Record<CastRole, string> = {
  pose: "姿势",
  face: "脸/身份",
  body: "身材",
  outfit: "穿搭",
  scene: "场景/背景",
  style: "风格",
};

export const ROLE_HELP: Record<CastRole, string> = {
  pose: "骨架或姿态参考。组合时自动排 <image1>，且必须配一句具体姿势文字。",
  face: "脸部特写，锁定「是谁」。",
  body: "身材与体态，锁定比例。没有 face 是正常的。",
  outfit: "服装的版型、面料、垂坠。文字写不清的用图。",
  scene: "背景、环境、光线氛围。",
  style: "画风、色调、质感。",
};

/**
 * 每个 role 的默认提示词句式。
 * resolve 时按 role 顺序拼接，占位符替换成真实 <imageN>。
 * 这些是「AI 构建提示词」的落点——role 变了句式就变。
 */
export const ROLE_TEMPLATE: Record<CastRole, string> = {
  pose: "Pose exactly as {{pose}}, with the body position described below.",
  face: "Face identity MUST match {{face}} exactly — same facial structure, same eyes, same lips.",
  body:
    "FIGURE — copy {{body}} proportions literally: soft but not slim, soft but not heavy. " +
    "Flat clean stomach, NO rounded belly, NO bloating. Softly defined waist NOT pinched NOT wasp, " +
    "waist nearly continuous with hip.",
  outfit: "Outfit per {{outfit}} — keep the cut, fabric and drape as shown.",
  scene: "Background and lighting per {{scene}}.",
  style: "Visual style per {{style}}.",
};

/**
 * 组合顺序：pose 必须最前（edit 模式硬要求），其余按身份 → 身形 → 服装 → 环境。
 * 图序与提示词段落都用这个顺序。
 */
export const ROLE_ORDER: readonly CastRole[] = [
  "pose",
  "face",
  "body",
  "outfit",
  "scene",
  "style",
];

export function isRole(value: unknown): value is CastRole {
  return typeof value === "string" && (CAST_ROLES as readonly string[]).includes(value);
}

/** 旧数据兼容：早期字段叫 slot，取值与本表的 role 一一对应。 */
export function roleFromLegacy(slot: unknown): CastRole {
  return isRole(slot) ? slot : "face";
}
