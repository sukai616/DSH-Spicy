import { copyFile, mkdir, stat } from "node:fs/promises";
import { basename, extname, join, resolve } from "node:path";
import { homedir, tmpdir } from "node:os";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

/**
 * 把图库/资源库里的图复制到当前工作区，让 read_image 能打开；可选裁剪与压缩。
 *
 * 为什么需要这个工具：`read_image` 只放行「当前工作区」与「临时目录」。
 * 直读图库路径会返回形如 `xx is a private Bot, and other Bots cannot reach its files`
 * 的报错——那是沙箱拦了越界路径，不是图坏了、也不是模型没有视觉能力。
 *
 * 为什么还要裁剪/压缩：官方 Qwen-Image-Edit 文档指出输入图到 2048² 级别会降低输出质量，
 * 建议压到约 1MP；而参考图常带 UI 覆盖层、水印、无关背景。裁到目标区域能同时解决
 * 「降质」和「干扰」两个问题，比在 prompt 里写排除句有效得多。
 */

const IMAGE_EXT = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif"]);
const exec = promisify(execFile);

export interface InspectArgs {
  id?: string | undefined;
  path?: string | undefined;
  name?: string | undefined;
  /** 裁剪：相对比例 0–1，左上角为原点。四个都给才生效。 */
  crop?: { left: number; top: number; right: number; bottom: number } | undefined;
  /** 压缩：最长边不超过该像素值；0 表示不压缩。默认 0。 */
  max_side?: number | undefined;
}

export interface InspectResult {
  copy: string;
  source: string;
  bytes: number;
  width: number | null;
  height: number | null;
  original_width: number | null;
  original_height: number | null;
  applied: string[];
  note: string;
}

function expand(p: string) {
  return p.startsWith("~/") ? join(homedir(), p.slice(2)) : p;
}

/** 32 位十六进制 id 既可能是资源，也可能是任务；两个目录都探一次。 */
function candidatesFor(id: string, library: string) {
  return [
    join(library, "assets/images", id, "image.png"),
    join(library, "images", id, "image.png"),
  ];
}

/** 用 Python/PIL 做裁剪与缩放；Node 侧没有图像库，而插件本来就依赖带 Pillow 的 Python。 */
async function transform(
  python: string,
  source: string,
  target: string,
  crop: InspectArgs["crop"],
  maxSide: number,
) {
  const script = `
import sys
from PIL import Image
src, dst = sys.argv[1], sys.argv[2]
left, top, right, bottom = (float(x) for x in sys.argv[3:7])
max_side = int(sys.argv[7])
im = Image.open(src)
if im.mode not in ("RGB", "RGBA"):
    im = im.convert("RGB")
w, h = im.size
applied = []
if right > left and bottom > top:
    box = (round(left * w), round(top * h), round(right * w), round(bottom * h))
    if box[2] - box[0] >= 8 and box[3] - box[1] >= 8:
        im = im.crop(box)
        applied.append(f"crop:{box[0]},{box[1]},{box[2]},{box[3]}")
if max_side > 0 and max(im.size) > max_side:
    im.thumbnail((max_side, max_side), Image.LANCZOS)
    applied.append(f"resize:{im.size[0]}x{im.size[1]}")
im.save(dst, format="PNG", optimize=True)
print("|".join(applied) if applied else "none")
`;
  const cropArgs = crop ? [crop.left, crop.top, crop.right, crop.bottom] : [0, 0, 0, 0];
  const { stdout } = await exec(python, [
    "-c", script, source, target,
    ...cropArgs.map(String), String(maxSide),
  ], { timeout: 60000 });
  return stdout.trim();
}

/** 从 PNG 头读宽高；其他格式返回 null，不引入依赖。 */
async function pngSize(path: string) {
  try {
    const { open } = await import("node:fs/promises");
    const handle = await open(path, "r");
    try {
      const buf = Buffer.alloc(24);
      await handle.read(buf, 0, 24, 0);
      if (buf.subarray(1, 4).toString() !== "PNG") return null;
      return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
    } finally {
      await handle.close();
    }
  } catch {
    return null;
  }
}

export async function inspectImage(args: InspectArgs, library: string, python?: string): Promise<InspectResult> {
  if (!args.id && !args.path) throw Error("需要 id（资源/任务 ID）或 path（本机图片路径）之一");
  if (args.id && args.path) throw Error("id 与 path 只能二选一");
  if (args.crop) {
    const { left, top, right, bottom } = args.crop;
    const values = [left, top, right, bottom];
    if (values.some((v) => typeof v !== "number" || Number.isNaN(v) || v < 0 || v > 1))
      throw Error("crop 的四个值都是 0–1 的比例（左上角为原点）");
    if (right <= left || bottom <= top)
      throw Error("crop 需要 right > left 且 bottom > top");
  }

  let source: string;
  if (args.path) {
    source = resolve(expand(args.path));
  } else {
    const id = String(args.id);
    if (!/^[a-f0-9]{32}$/.test(id)) throw Error("id 应为 32 位十六进制（资源 ID 或任务 ID）");
    const found: string[] = [];
    for (const candidate of candidatesFor(id, library)) {
      try {
        await stat(candidate);
        found.push(candidate);
      } catch {
        // 该位置没有这张图，试下一个
      }
    }
    if (found.length === 0)
      throw Error(`找不到 id ${id}：资源库（assets/images）与图库（images）下都没有这张图。先用 qwen_image_resources 或 qwen_image_status 确认 ID。`);
    source = found[0]!;
  }

  const info = await stat(source);
  if (!info.isFile()) throw Error(`不是文件：${source}`);
  const ext = extname(source).toLowerCase();
  if (!IMAGE_EXT.has(ext))
    throw Error(`不是支持的图片格式（${ext || "无扩展名"}）：${source}。只支持 PNG/JPEG/WebP/GIF。`);

  // 目标文件名：默认原名；用 id 读取时带 8 位 id 前缀，避免多个资源库的 image.png 互相覆盖；
  // 有变换时加 .prepared.png 后缀，避免和原图混淆。
  const baseName = args.name
    ? basename(args.name)
    : args.id
      ? `${String(args.id).slice(0, 8)}-${basename(source)}`
      : basename(source);
  const stem = baseName.replace(/\.[^.]+$/, "");
  const wantsTransform = Boolean(args.crop) || (args.max_side ?? 0) > 0;
  const fileName = wantsTransform ? `${stem}.prepared.png` : baseName;

  // 优先工作区；不可写时退到系统临时目录。
  const dirs = [join(process.cwd(), ".inspect-cache"), join(tmpdir(), "qwen-inspect")];
  let copy = "";
  let lastError: unknown;
  for (const dir of dirs) {
    try {
      await mkdir(dir, { recursive: true });
      const target = join(dir, fileName);
      if (wantsTransform && python) {
        const applied = await transform(python, source, target, args.crop, args.max_side ?? 0);
        if (applied === "none") await copyFile(source, target);
      } else {
        await copyFile(source, target);
      }
      copy = target;
      break;
    } catch (error) {
      lastError = error;
    }
  }
  if (!copy) throw Error(`无法写入可读副本：${lastError instanceof Error ? lastError.message : String(lastError)}`);

  const size = await pngSize(copy);
  const originalSize = await pngSize(source);
  const applied: string[] = [];
  if (args.crop) applied.push("crop");
  if ((args.max_side ?? 0) > 0) applied.push("resize");
  if (wantsTransform && !python) applied.push("skipped:no-python");

  return {
    copy,
    source,
    bytes: (await stat(copy)).size,
    width: size?.width ?? null,
    height: size?.height ?? null,
    original_width: originalSize?.width ?? null,
    original_height: originalSize?.height ?? null,
    applied,
    note: wantsTransform
      ? "已按 crop/max_side 处理并写入可读副本。对 copy 路径调用 read_image 查看裁剪结果是否符合预期；不满意就调整比例重试，原图未改动。要拿裁剪副本出图须先 qwen_image_import(path=copy) 拿新资源 ID。"
      : "现在对 copy 路径调用 read_image。原始文件未改动；这是可读副本，不是新资源，不需要导入。",
  };
}