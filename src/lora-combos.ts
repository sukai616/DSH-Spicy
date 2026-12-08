import type { Resource } from "./resources.js";

/**
 * Built-in LoRA combinations (the 纪实真实 / 商业锐利 / 干净美颜 buttons in the
 * advanced-settings panel). Shared by the panel and the agent so both offer the
 * same recipes; `entries` match LoRA file names in the resource library.
 */
export interface LoraStyle {
  id: string;
  label: string;
  hint: string;
  entries: { re: RegExp; scale: number }[];
  /** Requests the agent may recommend this combination for. */
  useCases?: string[];
  /** Prompt words the combination needs to take effect. */
  triggerWords?: string[];
}

export const LORA_STYLES: LoraStyle[] = [
  {
    id: "real",
    label: "纪实真实",
    hint: "毛孔雀斑最自然。再次点击可取消该组合。",
    entries: [
      { re: /turbo8/i, scale: 0.5 },
      { re: /anything2real/i, scale: 0.3 },
    ],
    useCases: ["皮肤质感", "雀斑毛孔", "纪实人像（不锁身份）"],
  },
  {
    id: "commercial",
    label: "商业锐利",
    hint: "边缘锐利通透，适合产品、建筑、杂志硬照。再次点击可取消该组合。",
    entries: [
      { re: /turbo8/i, scale: 0.3 },
      { re: /photo-aesthetics/i, scale: 0.5 },
    ],
    useCases: ["产品图", "建筑", "杂志硬照"],
  },
  {
    id: "clean",
    label: "干净美颜",
    hint: "皮肤干净无瑕，适合美妆护肤、网红精修。再次点击可取消该组合。",
    entries: [
      { re: /turbo8/i, scale: 0.5 },
      { re: /casual-phone/i, scale: 0.5 },
    ],
    useCases: ["美妆护肤", "网红精修", "平滑干净的脸"],
    triggerWords: ["lbxstyle"],
  },
  {
    id: "none",
    label: "清除 LoRA",
    hint: "移除全部 LoRA。插画、二次元等风格不应叠加真实感 LoRA。",
    entries: [],
  },
];

/** Agent-facing view: each combination resolved against the real library. */
export function resolveCombos(items: Resource[]) {
  const loras = items.filter((r) => r.kind === "lora" && r.path);
  return LORA_STYLES.filter((style) => style.entries.length).map((style) => {
    const picked = style.entries.map((entry) => ({
      entry,
      lora: loras.find((l) => entry.re.test(l.path!)),
    }));
    return {
      id: style.id,
      label: style.label,
      hint: style.hint.replace("再次点击可取消该组合。", "").trim(),
      use_cases: style.useCases ?? [],
      trigger_words: style.triggerWords ?? [],
      available: picked.every((p) => p.lora),
      lora_paths: picked.filter((p) => p.lora).map((p) => p.lora!.path!),
      lora_scales: picked.filter((p) => p.lora).map((p) => p.entry.scale),
      lora_names: picked.filter((p) => p.lora).map((p) => p.lora!.name),
      missing: picked.filter((p) => !p.lora).map((p) => p.entry.re.source),
    };
  });
}
