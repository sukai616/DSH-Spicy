import { readFile, writeFile } from "node:fs/promises";
import { basename, extname } from "node:path";

/**
 * Sidecar notes for a LoRA: `<name>.json` beside `<name>.safetensors`.
 *
 * Every field is optional and an undocumented LoRA still works. The agent uses
 * these notes to recommend a combination; the plan check uses them for warnings
 * only (wrong mode, scale outside the range, exclusive/conflicting stacks), never
 * to silently reject a user's choice.
 */
export const LORA_MODES = ["txt2img", "variation", "edit", "controlnet", "inpaint"] as const;
export type LoraMode = (typeof LORA_MODES)[number];
export interface LoraMeta {
  /** Display name; overrides the file name in the resource list. */
  name?: string;
  /** One sentence: what the LoRA changes in the picture. */
  description?: string;
  /** Typical requests it fits, e.g. ["product shots", "skin texture"]. */
  use_cases?: string[];
  /** Words that must appear in the prompt for the LoRA to take effect. */
  trigger_words?: string[];
  /** Recommended weight when the agent has no better reason. */
  default_scale?: number;
  /** Weight range known to work, [min, max] within 0–2. */
  scale_range?: [number, number];
  /** Generation modes it was verified with. */
  modes?: LoraMode[];
  /** True when it should not be stacked with any other LoRA. */
  exclusive?: boolean;
  /** Other LoRAs (file stem or display name) it must not be stacked with. */
  conflicts?: string[];
  /** LoRAs it is usually paired with. */
  pairs_with?: string[];
  /** Free-form caveats shown to the agent. */
  notes?: string;
}

const text = (value: unknown, max: number) =>
  typeof value === "string" && value.trim() ? value.trim().slice(0, max) : undefined;
const list = (value: unknown, items = 12, max = 120) =>
  Array.isArray(value)
    ? value
        .filter((v): v is string => typeof v === "string" && v.trim() !== "")
        .map((v) => v.trim().slice(0, max))
        .slice(0, items)
    : undefined;
const weight = (value: unknown) =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 2 ? value : undefined;

/** Keep only well-formed fields; unknown keys (e.g. import bookkeeping) are ignored. */
export function parseLoraMeta(input: unknown): LoraMeta {
  if (!input || typeof input !== "object" || Array.isArray(input)) return {};
  const raw = input as Record<string, unknown>,
    meta: LoraMeta = {};
  const name = text(raw.name, 180),
    description = text(raw.description, 500),
    notes = text(raw.notes, 1000),
    useCases = list(raw.use_cases),
    triggers = list(raw.trigger_words, 8, 80),
    conflicts = list(raw.conflicts, 16, 180),
    pairs = list(raw.pairs_with, 16, 180),
    scale = weight(raw.default_scale);
  if (name) meta.name = name;
  if (description) meta.description = description;
  if (notes) meta.notes = notes;
  if (useCases?.length) meta.use_cases = useCases;
  if (triggers?.length) meta.trigger_words = triggers;
  if (conflicts?.length) meta.conflicts = conflicts;
  if (pairs?.length) meta.pairs_with = pairs;
  if (scale !== undefined) meta.default_scale = scale;
  if (Array.isArray(raw.scale_range) && raw.scale_range.length === 2) {
    const low = weight(raw.scale_range[0]),
      high = weight(raw.scale_range[1]);
    if (low !== undefined && high !== undefined && low <= high) meta.scale_range = [low, high];
  }
  if (Array.isArray(raw.modes)) {
    const modes = raw.modes.filter((m): m is LoraMode =>
      typeof m === "string" && (LORA_MODES as readonly string[]).includes(m),
    );
    if (modes.length) meta.modes = [...new Set(modes)];
  }
  if (typeof raw.exclusive === "boolean") meta.exclusive = raw.exclusive;
  return meta;
}

/** A LoRA counts as documented once it says what it is for. */
export function documented(meta: LoraMeta | undefined) {
  return Boolean(meta?.description || meta?.use_cases?.length);
}

/**
 * Read `<file>.json` next to the LoRA. Missing sidecar → `{}` without error;
 * unreadable JSON → `error` so the resource list can warn instead of hiding it.
 */
export async function readLoraMeta(file: string): Promise<{ meta: LoraMeta; error?: string }> {
  const sidecar = file.replace(/\.safetensors$/i, ".json");
  try {
    return { meta: parseLoraMeta(JSON.parse(await readFile(sidecar, "utf8"))) };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { meta: {} };
    return { meta: {}, error: "LoRA 说明文件无法解析：" + basename(sidecar) };
  }
}

/** File stem used to match `conflicts` / `pairs_with` entries. */
export const loraStem = (path: string) => basename(path, extname(path)).toLowerCase();

/** Whether a conflicts/pairs entry refers to this LoRA (stem or display name, case-insensitive). */
export function loraMatches(entry: string, lora: { path: string; name: string }) {
  const needle = entry.trim().toLowerCase();
  if (!needle) return false;
  const stem = loraStem(lora.path),
    name = lora.name.toLowerCase().replace(/\.safetensors$/i, "");
  return stem === needle || name === needle || (needle.length >= 4 && stem.includes(needle));
}

/** Tool parameter schema for LoRA notes (qwen_image_import and qwen_image_plan lora_notes). */
export const LORA_NOTES_PARAMETER = {
  type: "object",
  additionalProperties: false,
  description:
    "LoRA notes written next to the file (only facts from the model card or the user; leave unknown fields out): name, description (one sentence: what it changes), use_cases, trigger_words, default_scale, scale_range [min,max], modes (txt2img/variation/edit/controlnet/inpaint), exclusive, conflicts, pairs_with, notes.",
  properties: {
    name: { type: "string" },
    description: { type: "string" },
    use_cases: { type: "array", items: { type: "string" } },
    trigger_words: { type: "array", items: { type: "string" } },
    default_scale: { type: "number" },
    scale_range: { type: "array", items: { type: "number" } },
    modes: { type: "array", items: { type: "string" } },
    exclusive: { type: "boolean" },
    conflicts: { type: "array", items: { type: "string" } },
    pairs_with: { type: "array", items: { type: "string" } },
    notes: { type: "string" },
  },
} as const;

/** Merge notes into a LoRA's sidecar JSON, keeping import bookkeeping and other fields. */
export async function writeLoraNotes(file: string, notes: LoraMeta, extra: Record<string, string> = {}) {
  const sidecar = file.replace(/\.safetensors$/i, ".json");
  let record: Record<string, unknown> = {};
  try {
    record = JSON.parse(await readFile(sidecar, "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT")
      throw Error("现有说明文件无法解析，先修复或删除它：" + basename(sidecar));
  }
  const merged = { ...record, ...notes, ...extra };
  await writeFile(sidecar, JSON.stringify(merged, null, 2) + "\n", { mode: 0o600 });
  return { sidecar, meta: parseLoraMeta(merged) };
}
