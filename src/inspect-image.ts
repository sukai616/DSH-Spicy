import { copyFile, mkdir, stat } from "node:fs/promises";
import { basename, extname, join, resolve } from "node:path";
import { homedir } from "node:os";

/**
 * 把图库/资源库里的图复制到当前工作区，让 read_image 能打开。
 *
 * 为什么需要这个工具：`read_image` 只放行「当前工作区」与「临时目录」。
 * 直读图库路径会返回形如 `xx is a private Bot, and other Bots cannot reach its files`
 * 的报错——那是沙箱拦了越界路径，不是图坏了、也不是模型没有视觉能力。
 * 过去这件事写在技能里让 Agent 现拼 mkdir/cp，实测会绕很久；
 * 这里把机械步骤固定下来，调用方只需要拿到可读路径。
 */

const IMAGE_EXT = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif"]);

export interface InspectArgs {
  id?: string | undefined;
  path?: string | undefined;
  name?: string | undefined;
}

export interface InspectResult {
  copy: string;
  source: string;
  bytes: number;
  width: number | null;
  height: number | null;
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

export async function inspectImage(args: InspectArgs, library: string): Promise<InspectResult> {
  if (!args.id && !args.path) throw Error("需要 id（资源/任务 ID）或 path（本机图片路径）之一");
  if (args.id && args.path) throw Error("id 与 path 只能二选一");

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

  // 复制到当前工作区；工作区不可写时退到系统临时目录。
  const targetDir = join(process.cwd(), ".inspect-cache");
  const fileName = args.name ? basename(args.name) : basename(source);
  let copy: string;
  try {
    await mkdir(targetDir, { recursive: true });
    copy = join(targetDir, fileName);
    await copyFile(source, copy);
  } catch {
    const fallback = join(process.env.TMPDIR ?? "/tmp", "qwen-inspect");
    await mkdir(fallback, { recursive: true });
    copy = join(fallback, fileName);
    await copyFile(source, copy);
  }

  const size = await pngSize(copy);
  return {
    copy,
    source,
    bytes: info.size,
    width: size?.width ?? null,
    height: size?.height ?? null,
    note: "现在对 copy 路径调用 read_image。原始文件未改动；这是可读副本，不是新资源，不需要导入。",
  };
}
