import type { Job } from "../shared.js";
export interface LoraChoice {
  path: string;
  name: string;
  scale: number;
  enabled?: boolean;
  missing?: boolean;
}
export interface CreationDraft {
  imageMode?: "default" | "quality" | "turbo";
  prompt: string;
  negativePrompt: string;
  guidance: number;
  scheduler: "linear" | "flow_match_euler_discrete" | "seedvr2_euler";
  /** 文本编码器档位。full = 完整 Qwen3-VL-8B（默认）；small = 0.8B 替代，仅英文可靠。 */
  textEncoder: "full" | "small";
  missingResources?: Record<string, string>;
  size: string;
  steps: number;
  seed: string;
  /** 分组模式：非空时参考图与提示词段由后端按分组展开，手选图必须为空。 */
  castId?: string;
  castLabel?: string;
  sourceId: string;
  sourceName: string;
  additionalSourceIds: string[];
  additionalSourceNames: string[];
  referenceMode: "variation" | "edit";
  changeStrength: number;
  loras: LoraChoice[];
  controlId: string;
  controlName: string;
  controlEnabled: boolean;
  controlStrength: number;
  maskId: string;
  maskName: string;
  maskEnabled: boolean;
  maskSourceId: string;
  maskSourceName: string;
}
export const draftDefaults: CreationDraft = {
  imageMode: "default",
  prompt: "",
  negativePrompt: "",
  guidance: 1,
  scheduler: "linear",
  textEncoder: "full",
  size: "896x1216",
  steps: 8,
  seed: "",
  castId: "",
  castLabel: "",
  sourceId: "",
  sourceName: "",
  additionalSourceIds: [],
  additionalSourceNames: [],
  referenceMode: "variation",
  changeStrength: 0.45,
  loras: [],
  controlId: "",
  controlName: "",
  controlEnabled: false,
  controlStrength: 1,
  maskId: "",
  maskName: "",
  maskEnabled: false,
  maskSourceId: "",
  maskSourceName: "",
};
export const controlled = (draft: CreationDraft) =>
  Boolean(draft.controlEnabled || draft.maskEnabled);

/**
 * 画面比例是必选项，每个比例自带三档尺寸：快稿 / 中档 / 官方档。
 *
 * 七个比例就是权重包 README「Supported Aspect Ratios」的官方预设
 * （~/qwen-image-2.1-turbo/README.md:111-117），不多不少。
 * 官方那些数不是数学精确比例（16:9 实为 43:24，偏差 0.78%），而是按 32 像素
 * 对齐的近似值（32 = latent 下采样 ×2），模型就在这个分布上训练 —— 不要「修正」。
 *
 * 因此三档全部按 32 的倍数取值，这不只是为了好看：原生参考编辑
 * （reference_mode=edit）硬性要求宽高都是 32 的倍数，16 倍数会让该功能直接报错。
 *
 * 快稿与中档由官方档等比缩小后吸附到 32 倍数，比例与官方保持一致。
 * 默认中档：官方档在本机 24GB / M3 上很慢（纯文生图 2048² 实测约 23 分钟，参考编辑更久），不适合作默认。
 */
export const ASPECT_RATIOS = [
  { label: "1:1", width: 1, height: 1, sizes: ["512x512", "1024x1024", "2048x2048"] },
  { label: "4:3", width: 4, height: 3, sizes: ["608x448", "1216x896", "2400x1792"] },
  { label: "3:4", width: 3, height: 4, sizes: ["448x608", "896x1216", "1792x2400"] },
  { label: "3:2", width: 3, height: 2, sizes: ["640x416", "1280x832", "2528x1696"] },
  { label: "2:3", width: 2, height: 3, sizes: ["416x640", "832x1280", "1696x2528"] },
  { label: "16:9", width: 16, height: 9, sizes: ["704x384", "1376x768", "2752x1536"] },
  { label: "9:16", width: 9, height: 16, sizes: ["384x704", "768x1376", "1536x2752"] },
] as const;

/** 三档的语义名，UI 与默认值共用，避免「第几档」这种裸索引散落各处。 */
export const SIZE_TIERS = ["快稿", "中档", "官方"] as const;
/** 默认档位 = 中档。 */
export const DEFAULT_TIER = 1;

export type AspectRatio = (typeof ASPECT_RATIOS)[number];

/** 旧草稿与复用任务里可能出现历史尺寸，按最接近的宽高比归类，保证永远有一个比例被选中。 */
export function ratioForSize(size: string): AspectRatio {
  const [w = 0, h = 0] = size.split("x").map(Number);
  if (!(w > 0) || !(h > 0)) return ASPECT_RATIOS[0];
  const target = w / h;
  return ASPECT_RATIOS.reduce((best, next) =>
    Math.abs(Math.log(next.width / next.height / target)) <
    Math.abs(Math.log(best.width / best.height / target))
      ? next
      : best,
  );
}

/** 切比例时保留当前档位：在同序号阶梯里取对应尺寸，越界则退回该比例最大档。 */
export function sizeForRatio(ratio: AspectRatio, current: string): string {
  const tiers = ratioForSize(current).sizes as readonly string[];
  const index = tiers.indexOf(current);
  const clamped = Math.min(Math.max(index, 0), ratio.sizes.length - 1);
  // 阶梯在 ASPECT_RATIOS 里是字面量，clamped 一定落在有效区间内。
  return ratio.sizes[clamped]!;
}

/** 尺寸是否属于该比例的阶梯。是则原样返回，否则按档位换算，避免出现非法组合。 */
export function normalizeSize(ratio: AspectRatio, size: string): string {
  return (ratio.sizes as readonly string[]).includes(size)
    ? size
    : sizeForRatio(ratio, size);
}
export function generationPayload(
  draft: CreationDraft,
  remote: boolean,
  id: string,
) {
  const useCast = Boolean(draft.castId?.trim());
  const loras = draft.loras.filter((l) => l.enabled !== false),
    sourceId = draft.maskEnabled
      ? draft.maskSourceId || draft.sourceId
      : draft.sourceId;
  const [width, height] = draft.size.split("x").map(Number),
    seed = draft.seed.trim() === "" ? null : Number(draft.seed);
  if (!["variation", "edit"].includes(draft.referenceMode ?? "variation")) throw Error("参考图模式无效");
  const additional = (draft.additionalSourceIds ?? []).filter(Boolean);
  const allSources = sourceId ? [sourceId, ...additional] : [];
  if (useCast && (allSources.length || draft.controlEnabled || draft.maskEnabled))
    throw Error("使用分组时不要再手动选择参考图、控制图或蒙版；分组会自带参考图");
  if (additional.length && (draft.referenceMode !== "edit" || draft.maskEnabled || draft.controlEnabled))
    throw Error("多图参考只用于原生参考编辑，不能叠加蒙版或结构控制");
  if (allSources.length > 8) throw Error("多图参考最多8张");
  const editing = draft.referenceMode === "edit" && Boolean(sourceId) && !draft.maskEnabled;
  if (editing && (draft.controlEnabled || draft.scheduler !== "linear" || width! % 32 || height! % 32))
    throw Error("原生参考编辑需要 linear、32的倍数尺寸，且不能叠加结构控制");
  if (loras.some((l) => l.missing))
    throw Error("请重新选择失效的 LoRA，或停用它");
  const missing = draft.missingResources ?? {};
  if (
    (draft.maskEnabled &&
      (missing.maskSourceId ||
        (!draft.maskSourceId && missing.sourceId) ||
        missing.maskId)) ||
    (draft.controlEnabled && missing.controlId) ||
    (!draft.maskEnabled && missing.sourceId)
  )
    throw Error("预设引用的图片已失效，请重新选择或移除失效引用");
  if (missing.sourceExtra)
    throw Error("多图参考中有图片已失效，请重新选择或移除");
  if (
    !Number.isFinite(draft.guidance) ||
    draft.guidance < 1 ||
    draft.guidance > 10 ||
    draft.negativePrompt.length > 8000
  )
    throw Error("负向提示词或引导强度无效");
  if (
    !["linear", "flow_match_euler_discrete", "seedvr2_euler"].includes(
      draft.scheduler,
    )
  )
    throw Error("调度器无效");
  if (controlled(draft) && draft.scheduler !== "linear")
    throw Error("结构控制与局部重绘仅支持 linear 调度器，请切换后再生成");
  if (
    remote &&
    (draft.negativePrompt.trim() ||
      draft.guidance !== 1 ||
      draft.scheduler !== "linear")
  )
    throw Error("当前远程接口不支持负向提示词、CFG 与调度器");
  if (!draft.prompt.trim()) throw Error("先描述你想看到的画面");
  if (seed !== null && (!Number.isInteger(seed) || seed < 0 || seed >= 2 ** 32))
    throw Error("种子需为0–4294967295的整数");
  if (!Number.isInteger(draft.steps) || draft.steps < 1 || draft.steps > 60)
    throw Error("步数需为1–60");
  if (
    [width, height].some(
      (n) =>
        !Number.isInteger(n) ||
        Number(n) < 256 ||
        Number(n) > 4096 ||
        Number(n) % 16,
    )
  )
    throw Error("输出尺寸无效");
  if (remote && (sourceId || additional.length || loras.length || controlled(draft)))
    throw Error(
      "参考图、LoRA、ControlNet 和蒙版仅支持本地模式；请切换本地模式或移除已选参数",
    );
  if (draft.controlEnabled && !draft.controlId)
    throw Error("请先选择 ControlNet 控制图，或关闭结构控制");
  if (draft.maskEnabled && (!draft.maskId || !sourceId))
    throw Error("局部重绘需要同时选择原图和蒙版，或关闭局部重绘");
  if (draft.controlEnabled && sourceId && !draft.maskEnabled)
    throw Error(
      "控制图与参考原图同时使用时，请开启局部重绘并选择蒙版；仅用结构控制时可移除原图",
    );
  if (
    sourceId &&
    !draft.maskEnabled &&
    !additional.length &&
    (!Number.isFinite(draft.changeStrength) ||
      draft.changeStrength < 0.05 ||
      draft.changeStrength > 0.95)
  )
    throw Error("参考图变化幅度范围5%–95%");
  if (
    draft.loras.length > 8 ||
    loras.some((l) => !Number.isFinite(l.scale) || l.scale < 0 || l.scale > 2)
  )
    throw Error("LoRA 最多8个，权重范围0–2");
  if (
    draft.controlEnabled &&
    (!Number.isFinite(draft.controlStrength) ||
      draft.controlStrength < 0 ||
      draft.controlStrength > 1)
  )
    throw Error("控制强度范围0–1");
  return {
    id,
    prompt: draft.prompt,
    ...(useCast ? { cast: draft.castId!.trim() } : {}),
    ...(draft.imageMode && draft.imageMode !== "default" ? {image_mode: draft.imageMode} : {}),
    width,
    height,
    steps: draft.steps,
    seed,
    ...(!remote
      ? {
          negative_prompt: draft.negativePrompt.trim() || null,
          guidance: draft.guidance,
          scheduler: draft.scheduler,
          text_encoder: draft.textEncoder,
        }
      : {}),
    ...(useCast
      ? {}
      : allSources.length > 1
      ? { source_image_ids: allSources, reference_mode: "edit" as const }
      : sourceId
      ? {
          source_image_id: sourceId,
          ...(!draft.maskEnabled
            ? editing ? { reference_mode: "edit" as const } : { change_strength: draft.changeStrength }
            : {}),
        }
      : {}),
    ...(loras.length
      ? {
          lora_paths: loras.map((l) => l.path),
          lora_scales: loras.map((l) => l.scale),
          lora_names: loras.map((l) => l.name),
        }
      : {}),
    ...(draft.controlEnabled
      ? {
          controlnet_image_id: draft.controlId,
          controlnet_strength: draft.controlStrength,
        }
      : {}),
    ...(draft.maskEnabled ? { mask_image_id: draft.maskId } : {}),
  };
}
export function reuseDraft(
  job: Job,
  asReference: boolean,
): Partial<CreationDraft> {
  return {
    prompt: job.prompt,
    imageMode: asReference ? "quality" : job.source === "remote" ? job.image_mode ?? "quality" : "default",
    negativePrompt: job.negative_prompt ?? "",
    guidance: job.guidance ?? 1,
    scheduler: job.scheduler ?? "linear",
    // 复用历史任务时保持原来的编码器档位；缺省按 full（不能静默降级成 small）。
    textEncoder: job.text_encoder === "small" ? "small" : "full",
    missingResources: {},
    size: normalizeSize(
      ratioForSize(`${job.width}x${job.height}`),
      `${job.width}x${job.height}`,
    ),
    steps: job.steps,
    seed: String(job.seed),
    sourceId: asReference
      ? job.id
      : job.mask_image_id
        ? ""
        : (job.source_image_ids?.[0] ?? job.source_image_id ?? ""),
    sourceName: asReference ? "上一张生成结果" : "参考原图",
    additionalSourceIds: !asReference && !job.mask_image_id ? (job.source_image_ids?.slice(1) ?? []) : [],
    additionalSourceNames: !asReference && !job.mask_image_id ? (job.source_image_ids?.slice(1).map(() => "多图参考") ?? []) : [],
    referenceMode: asReference ? "variation" : job.reference_mode ?? "variation",
    changeStrength: asReference ? 0.45 : (job.change_strength ?? 0.45),
    // A new reference variation starts with no previous control/mask; parameter reuse retains them.
    controlId: asReference ? "" : (job.controlnet_image_id ?? ""),
    controlName: "控制图",
    controlEnabled: !asReference && Boolean(job.controlnet_image_id),
    maskSourceId:
      asReference || !job.mask_image_id ? "" : (job.source_image_id ?? ""),
    maskSourceName: "参考原图",
    maskId: asReference ? "" : (job.mask_image_id ?? ""),
    maskName: "蒙版",
    maskEnabled: !asReference && Boolean(job.mask_image_id),
    controlStrength: job.controlnet_strength ?? 1,
    loras: (job.lora_paths ?? []).map((path, i) => ({
      path,
      name: job.lora_names?.[i] ?? path.split("/").at(-1) ?? "LoRA",
      scale: job.lora_scales?.[i] ?? 1,
    })),
  };
}
