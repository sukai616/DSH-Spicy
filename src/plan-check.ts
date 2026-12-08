import { realpath } from "node:fs/promises";
import { basename } from "node:path";
import { validateGeneration, type GenerationArgs } from "./generation-request.js";
import { loraMatches, type LoraMode } from "./lora-meta.js";
import { listResources, type Resource } from "./resources.js";
import { resolveConfig } from "./resolved-config.js";
import { withCast } from "./cast-expand.js";
import type { Worker } from "./worker.js";

/**
 * One place that explains a generation request in the user's terms and checks
 * it before anything is queued: the plan tool, the confirmation prompt and the
 * panel confirmation all use it, so what the user approves is what runs.
 */
export interface GenerationCheck {
  errors: string[];
  warnings: string[];
  summary: string[];
  /** Advanced settings in use; empty = plain generation. */
  advanced: string[];
}
export interface CheckEnvironment {
  local: boolean;
  /** Remote server without the Qwen gateway extensions (text-to-image only). */
  plainRemote: boolean;
  edit: { supported: boolean; reason?: string };
  catalog: Resource[];
  /** lora path as given → canonical path (null when it does not resolve). */
  loraPaths: Map<string, string | null>;
}

/** Settings that the "advanced" confirmation mode asks about. */
export function advancedSettings(a: Record<string, any>): string[] {
  const used: string[] = [];
  if (Array.isArray(a.lora_paths) && a.lora_paths.length) used.push("LoRA");
  // A cast group carries LoRAs the user already chose when building the group,
  // so a group alone does not count as a new advanced choice.
  if (a.controlnet_image_id) used.push("结构控制");
  if (a.mask_image_id) used.push("局部重绘");
  if (typeof a.negative_prompt === "string" && a.negative_prompt.trim()) used.push("负向提示词");
  if (a.guidance !== undefined && a.guidance !== null && a.guidance !== 1) used.push("CFG 引导强度");
  if (a.scheduler && a.scheduler !== "linear") used.push("调度器");
  if (a.text_encoder === "small") used.push("小文本编码器");
  if (a.steps !== undefined && a.steps !== null && a.steps !== 8) used.push("采样步数");
  if (a.image_mode) used.push("远程档位");
  return used;
}

function modeOf(a: GenerationArgs): LoraMode {
  if (a.mask_image_id) return "inpaint";
  if (a.controlnet_image_id) return "controlnet";
  if (a.reference_mode === "edit" || a.source_image_ids?.length) return "edit";
  if (a.source_image_id) return "variation";
  return "txt2img";
}
const MODE_LABEL: Record<LoraMode, string> = {
  txt2img: "文生图",
  variation: "参考变体",
  edit: "原生参考编辑",
  controlnet: "结构控制",
  inpaint: "局部重绘",
};
const percent = (v: number) => `${Math.round(v * 100)}%`;

/** Pure part of the check (no I/O), so it can be unit-tested. */
export function analyzeGeneration(
  raw: Record<string, any>,
  expanded: GenerationArgs,
  env: CheckEnvironment,
): GenerationCheck {
  const errors: string[] = [],
    warnings: string[] = [],
    summary: string[] = [];
  const a = expanded;
  try {
    validateGeneration(a);
  } catch (e) {
    errors.push((e as Error).message);
  }
  if (!a.prompt?.trim()) errors.push("缺少画面描述 prompt");
  const width = a.width ?? 896,
    height = a.height ?? 1216,
    steps = a.steps ?? 8,
    scheduler = a.scheduler ?? "linear",
    mode = modeOf(a);
  for (const n of [width, height])
    if (!Number.isInteger(n) || n < 256 || n > 4096 || n % 16) errors.push("尺寸需为 256–4096 且是 16 的倍数");
  if (width * height > 2560 * 2560) warnings.push("总像素超过约 6.5MP，本机 24GB 可能在解码时显存不足");

  // Backend capability.
  if (env.local) {
    if (a.image_mode) errors.push("本机后端不接受 image_mode（本机已是 Turbo）");
    if (a.negative_prompt?.trim()) errors.push("本机 Turbo 不支持负向提示词，请改写成正面描述");
    if (a.guidance !== undefined && a.guidance !== 1) errors.push("本机 Turbo 的 CFG 只能是 1");
    if (steps !== 8) warnings.push(`本机 Turbo 固定 8 步，${steps} 步只会放大量化噪声`);
    if (a.text_encoder === "small" && mode !== "txt2img" && mode !== "variation")
      warnings.push(`${MODE_LABEL[mode]}在服务端强制使用 full 文本编码器，small 不生效`);
    else if (a.text_encoder === "small" && /[\u3400-\u9fff]/.test(a.prompt ?? ""))
      warnings.push("小文本编码器仅英文可靠，中文提示词与画面里的中文、数字会渲染错，建议改用 full");
  } else if (env.plainRemote) {
    if (mode !== "txt2img" || a.lora_paths?.length)
      errors.push("当前远程接口只支持基础文生图，不支持参考图、LoRA、结构控制或局部重绘");
  }
  if (mode === "edit") {
    if (!env.edit.supported) errors.push("当前后端不支持原生参考编辑" + (env.edit.reason ? `：${env.edit.reason}` : ""));
    if (width % 32 || height % 32) errors.push("原生参考编辑要求宽高都是 32 的倍数");
  }
  if ((mode === "edit" || mode === "controlnet" || mode === "inpaint") && scheduler !== "linear")
    errors.push(`${MODE_LABEL[mode]}只支持 linear 调度器`);
  if (a.controlnet_image_id && a.source_image_id && !a.mask_image_id)
    errors.push("控制图与参考原图同时使用时需要蒙版；只做结构控制就去掉原图");
  if (a.mask_image_id && !a.source_image_id) errors.push("局部重绘需要原图 source_image_id");

  // Image resources must really exist.
  const images = new Map(env.catalog.filter((r) => r.kind !== "lora").map((r) => [r.id, r]));
  const imageName = (id: string) => images.get(id)?.name ?? id.slice(0, 8);
  const refs: Array<[string, string | undefined]> = [
    ["参考图", a.source_image_id],
    ["控制图", a.controlnet_image_id],
    ["蒙版", a.mask_image_id],
    ...(a.source_image_ids ?? []).map((id): [string, string] => ["参考图", id]),
  ];
  for (const [label, id] of refs)
    if (id && !images.has(id)) errors.push(`${label} ${id} 不在资源库或图库中；先用 qwen_image_import 导入`);

  // LoRA: existence, weights and the sidecar notes.
  const loras = (a.lora_paths ?? []).map((path, i) => {
    const canonical = env.loraPaths.get(path) ?? null,
      resource = env.catalog.find((r) => r.kind === "lora" && r.path === canonical),
      scale = a.lora_scales?.[i] ?? 1;
    return { path, resource, scale, name: resource?.name ?? basename(path) };
  });
  if (loras.length > 8) errors.push("最多叠加 8 个 LoRA");
  for (const l of loras) {
    if (!l.resource) {
      errors.push(`LoRA 不在资源库：${l.name}；先用 qwen_image_resources 查真实路径`);
      continue;
    }
    if (!Number.isFinite(l.scale) || l.scale < 0 || l.scale > 2) errors.push(`${l.name} 的权重需在 0–2`);
    const meta = l.resource.meta ?? {};
    if (!l.resource.documented) warnings.push(`${l.name} 没有说明文件，用途靠文件名推断`);
    if (meta.scale_range && (l.scale < meta.scale_range[0] || l.scale > meta.scale_range[1]))
      warnings.push(`${l.name} 权重 ${l.scale} 超出说明里的推荐范围 ${meta.scale_range[0]}–${meta.scale_range[1]}`);
    if (meta.modes?.length && !meta.modes.includes(mode))
      warnings.push(`${l.name} 说明里只验证过 ${meta.modes.map((m) => MODE_LABEL[m]).join("/")}，当前是${MODE_LABEL[mode]}`);
    if (meta.exclusive && loras.length > 1) warnings.push(`${l.name} 说明里要求单独使用，不要和其他 LoRA 叠加`);
    for (const other of loras)
      if (other !== l && other.resource && meta.conflicts?.some((c) => loraMatches(c, { path: other.resource!.path!, name: other.name })))
        warnings.push(`${l.name} 说明里标注与 ${other.name} 冲突`);
    const prompt = (a.prompt ?? "").toLowerCase();
    const missing = (meta.trigger_words ?? []).filter((w) => !prompt.includes(w.toLowerCase()));
    if (missing.length) warnings.push(`${l.name} 需要触发词：${missing.join("、")}，提示词里还没有`);
  }

  // Human-readable summary, in the order of the panel.
  summary.push(
    `模式：${MODE_LABEL[mode]}` +
      (mode === "variation" ? `（变化幅度 ${percent(a.change_strength ?? 0.45)}）` : "") +
      (mode === "edit" ? `（${a.source_image_ids?.length ?? 1} 张参考图）` : ""),
  );
  if (typeof raw.cast === "string" && raw.cast.trim()) summary.push(`分组：${raw.cast.trim()}`);
  summary.push(`尺寸：${width}×${height}`);
  summary.push(
    loras.length
      ? "LoRA：" +
          loras
            .map((l) => `${l.name} @${l.scale}` + (l.resource?.meta?.description ? `（${l.resource.meta.description}）` : ""))
            .join("；")
      : "LoRA：不使用",
  );
  if (a.controlnet_image_id)
    summary.push(`结构控制：${imageName(a.controlnet_image_id)}，强度 ${percent(a.controlnet_strength ?? 1)}`);
  if (a.mask_image_id && a.source_image_id)
    summary.push(`局部重绘：原图 ${imageName(a.source_image_id)} + 蒙版 ${imageName(a.mask_image_id)}`);
  else if (a.source_image_ids?.length) summary.push(`参考图：${a.source_image_ids.map(imageName).join("、")}`);
  else if (a.source_image_id) summary.push(`参考图：${imageName(a.source_image_id)}`);
  summary.push(
    `采样：${steps} 步 · ${scheduler} · 文本编码器 ${a.text_encoder ?? "full"} · ` +
      (a.seed !== undefined && a.seed !== null ? `seed ${a.seed}` : "随机种子"),
  );
  if (a.negative_prompt?.trim()) summary.push(`负向提示词：${a.negative_prompt.trim().slice(0, 80)}`);
  if (a.guidance !== undefined && a.guidance !== 1) summary.push(`CFG：${a.guidance}`);
  if (a.image_mode) summary.push(`远程档位：${a.image_mode}`);
  const prompt = (raw.prompt ?? a.prompt ?? "").trim();
  if (prompt) summary.push(`画面：${prompt.length > 120 ? prompt.slice(0, 120) + "…" : prompt}`);
  return { errors, warnings, summary, advanced: advancedSettings({ ...raw, ...a }) };
}

/** Collect the environment and run {@link analyzeGeneration}. Never starts the model. */
export async function checkGeneration(worker: Worker, raw: Record<string, any>): Promise<GenerationCheck> {
  let expanded: GenerationArgs;
  try {
    expanded = (await withCast(worker, raw)).args as unknown as GenerationArgs;
  } catch (e) {
    return { errors: [(e as Error).message], warnings: [], summary: [], advanced: advancedSettings(raw) };
  }
  const local = worker.mode() !== "remote";
  const [catalog, edit, capabilities] = await Promise.all([
    listResources(resolveConfig(worker.transportConfig())),
    expanded.reference_mode === "edit" || expanded.source_image_ids?.length
      ? worker.referenceEditing()
      : Promise.resolve({ supported: true }),
    local ? Promise.resolve(null) : worker.capabilities().catch(() => null),
  ]);
  const loraPaths = new Map<string, string | null>();
  for (const path of expanded.lora_paths ?? [])
    loraPaths.set(path, typeof path === "string" ? await realpath(path).catch(() => null) : null);
  return analyzeGeneration(raw, expanded, {
    local,
    plainRemote: !local && !capabilities,
    edit,
    catalog: catalog.items,
    loraPaths,
  });
}
