import { open } from "node:fs/promises";

/**
 * LoRA 从网络导入的辅助：网址规范化（只认模型站）与兼容性检查（只认 Qwen-Image-2.1）。
 * 下载本身复用 image-import.ts 的公网地址校验与 DNS 钉住逻辑。
 */
export const LORA_HOSTS = [
  "huggingface.co",
  "hf.co",
  "hf-mirror.com",
  "civitai.com",
  "modelscope.cn",
  "www.modelscope.cn",
] as const;
const HOST_HINT = "LoRA 网址只支持 Hugging Face（含 hf-mirror.com）、Civitai、ModelScope 上的模型文件地址";

/**
 * 把模型页/文件页地址改成可直接下载的地址。
 * - Hugging Face：`/blob/<rev>/x.safetensors` → `/resolve/<rev>/x.safetensors`
 * - Civitai：`/models/<id>?modelVersionId=<v>` → `/api/download/models/<v>`
 * - ModelScope：`/file/view/<rev>/x.safetensors` → `/resolve/<rev>/x.safetensors`
 */
export function normalizeLoraURL(input: string): { url: URL; name: string } {
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    throw Error("请提供 LoRA 文件的完整 https 地址");
  }
  if (url.protocol !== "https:" || url.username || url.password) throw Error("LoRA 网址只接受不带用户名密码的 https 地址");
  const host = url.hostname.toLowerCase().replace(/^www\.(?=civitai\.com$)/, "");
  if (!(LORA_HOSTS as readonly string[]).includes(host)) throw Error(HOST_HINT);
  url.hash = "";
  let name = "";
  if (host === "civitai.com") {
    const version = url.searchParams.get("modelVersionId") ?? /^\/api\/download\/models\/(\d+)/.exec(url.pathname)?.[1];
    if (!version || !/^\d+$/.test(version))
      throw Error("Civitai 需要带 modelVersionId 的模型版本地址，或 /api/download/models/<版本号> 下载地址");
    url = new URL(`https://civitai.com/api/download/models/${version}`);
    return { url, name };
  }
  const path = url.pathname.replace(/\/(?:blob|file\/view)\//, "/resolve/");
  if (!/\/resolve\//.test(path) || !/\.safetensors$/i.test(path))
    throw Error("请给出具体 .safetensors 文件的地址（模型页 Files 里的那个文件），不是模型首页");
  url.pathname = path;
  url.search = host.endsWith("modelscope.cn") ? url.search : "";
  try {
    name = decodeURIComponent(path.split("/").pop() ?? "");
  } catch {}
  return { url, name };
}

/** Content-Disposition 里的文件名（Civitai 用它给出真实文件名）。 */
export function dispositionName(header: string | undefined) {
  if (!header) return "";
  const star = /filename\*\s*=\s*(?:UTF-8|utf-8)''([^;]+)/.exec(header)?.[1];
  if (star) {
    try {
      return decodeURIComponent(star.trim().replace(/^"|"$/g, ""));
    } catch {}
  }
  return /filename\s*=\s*"?([^";]+)"?/.exec(header)?.[1]?.trim() ?? "";
}

export interface LoraHeaderInfo {
  /** 能确定不兼容时的原因；有内容就不能导入。 */
  errors: string[];
  warnings: string[];
  /** 文件头元数据里与说明有关的字段（作者、触发词、基底…）。 */
  metadata: Record<string, string>;
  trigger_words: string[];
}

const METADATA_KEYS = [
  "name", "ss_output_name", "modelspec.title", "modelspec.description", "modelspec.trigger_phrase",
  "trigger_word", "trigger_words", "base_model", "ss_base_model_version", "modelspec.architecture",
  "author", "repoId", "instruction",
];

/** 纯判断，便于测试：按张量键名识别底模家族。 */
export function judgeLoraKeys(keys: string[], metadata: Record<string, string>): Omit<LoraHeaderInfo, "metadata" | "trigger_words"> {
  const errors: string[] = [], warnings: string[] = [];
  const has = (re: RegExp) => keys.some((k) => re.test(k));
  if (has(/(?:^|\.)(?:txt_mlp|add_k_proj|add_q_proj|add_v_proj|img_mlp\.net\.)/))
    errors.push("这是旧版 Qwen-Image（如 2509/2512/Edit 系列）的 LoRA，结构与本插件的 Qwen-Image-2.1 不兼容");
  else if (has(/(?:^|[._])(?:double_blocks|single_blocks|single_transformer_blocks)[._]/))
    errors.push("这是 Flux 系列的 LoRA，不能用在 Qwen-Image-2.1 上");
  else if (has(/(?:^|[._])(?:lora_unet_|lora_te\d?_|down_blocks|up_blocks|mid_block|input_blocks|output_blocks)/))
    errors.push("这是 Stable Diffusion / SDXL 系列的 LoRA，不能用在 Qwen-Image-2.1 上");
  else if (!has(/transformer_blocks\.\d+\./))
    warnings.push("没有识别出 Qwen-Image-2.1 的层名，可能不兼容；先用小图试一次");
  const base = [metadata.base_model, metadata.ss_base_model_version, metadata["modelspec.architecture"]]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
  if (base && !/2\.1|21|qwen_image_2(?!\d)/.test(base))
    warnings.push(`文件头写的基底是「${base}」，不是明确的 Qwen-Image-2.1，先小图试`);
  return { errors, warnings };
}

/** 读取 safetensors 文件头（validateLora 已保证格式正确）。 */
export async function inspectLora(path: string): Promise<LoraHeaderInfo> {
  const file = await open(path, "r");
  try {
    const size = Buffer.alloc(8);
    await file.read(size, 0, 8, 0);
    const length = Number(size.readBigUInt64LE());
    const header = Buffer.alloc(length);
    await file.read(header, 0, length, 8);
    const data = JSON.parse(header.toString("utf8")) as Record<string, unknown>;
    const raw = (data.__metadata__ ?? {}) as Record<string, unknown>;
    const metadata: Record<string, string> = {};
    for (const key of METADATA_KEYS)
      if (typeof raw[key] === "string" && raw[key]) metadata[key] = (raw[key] as string).slice(0, 400);
    const keys = Object.keys(data).filter((k) => k !== "__metadata__");
    const triggers = [metadata["modelspec.trigger_phrase"], metadata.trigger_word, metadata.trigger_words]
      .filter((v): v is string => Boolean(v))
      .map((v) => v.trim())
      .filter(Boolean)
      .slice(0, 4);
    return { ...judgeLoraKeys(keys, metadata), metadata, trigger_words: [...new Set(triggers)] };
  } finally {
    await file.close();
  }
}
