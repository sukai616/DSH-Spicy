import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
const execFileP = promisify(execFile);
import { tmpdir } from "node:os";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { inspectImage } from "../src/inspect-image.js";

/** 最小合法 PNG（1×1 透明），用于验证复制与尺寸解析。 */
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

let library = "";
let work = "";

beforeEach(async () => {
  library = await mkdtemp(join(tmpdir(), "inspect-lib-"));
  work = await mkdtemp(join(tmpdir(), "inspect-work-"));
  await mkdir(join(library, "assets/images", "a".repeat(32)), { recursive: true });
  await writeFile(join(library, "assets/images", "a".repeat(32), "image.png"), PNG);
  await mkdir(join(library, "images", "b".repeat(32)), { recursive: true });
  await writeFile(join(library, "images", "b".repeat(32), "image.png"), PNG);
});

afterEach(async () => {
  await rm(library, { recursive: true, force: true });
  await rm(work, { recursive: true, force: true });
});

describe("qwen_image_inspect", () => {
  test("copies a resource-library asset into the workspace and reports dimensions", async () => {
    const r = await inspectImage({ id: "a".repeat(32) }, library);
    expect(r.source).toContain(join("assets", "images"));
    expect(r.width).toBe(1);
    expect(r.height).toBe(1);
    expect(r.bytes).toBe(PNG.length);
    expect(r.note).toContain("read_image");
  });

  test("copies a gallery job output too", async () => {
    const r = await inspectImage({ id: "b".repeat(32) }, library);
    expect(r.source).toContain(join("images", "b".repeat(32)));
    expect(r.width).toBe(1);
  });

  test("distinct ids with the same image.png basename do not overwrite each other", async () => {
    const r1 = await inspectImage({ id: "a".repeat(32) }, library);
    const r2 = await inspectImage({ id: "b".repeat(32) }, library);
    expect(r1.copy).not.toBe(r2.copy);
    expect(r1.copy).toContain("aaaaaaaa-image.png");
    expect(r2.copy).toContain("bbbbbbbb-image.png");
  });

  test("a 32-hex id that exists nowhere names both locations", async () => {
    await expect(inspectImage({ id: "c".repeat(32) }, library))
      .rejects.toThrow(/assets\/images.*images|qwen_image_resources/);
  });

  test("rejects a malformed id instead of guessing a path", async () => {
    await expect(inspectImage({ id: "not-an-id" }, library)).rejects.toThrow(/32 位十六进制/);
  });

  test("requires exactly one of id and path", async () => {
    await expect(inspectImage({}, library)).rejects.toThrow(/id.*path/);
    await expect(inspectImage({ id: "a".repeat(32), path: "/tmp/x.png" }, library)).rejects.toThrow(/二选一/);
  });

  test("refuses a non-image file rather than copying it", async () => {
    const txt = join(work, "notes.txt");
    await writeFile(txt, "hello");
    await expect(inspectImage({ path: txt }, library)).rejects.toThrow(/不是支持的图片格式/);
  });

  test("copies an arbitrary absolute image path", async () => {
    const src = join(work, "ref.png");
    await writeFile(src, PNG);
    const r = await inspectImage({ path: src, name: "face.png" }, library);
    expect(r.copy.endsWith("face.png")).toBe(true);
    expect(r.width).toBe(1);
  });
});

describe("crop and downscale", () => {
  // 用真实 Python/PIL 验证；没有可用解释器时跳过，避免把环境问题当成代码失败。
  const python = process.env.QWEN_TEST_PYTHON ?? "";

  test("rejects crop values outside 0–1 and inverted boxes", async () => {
    await expect(inspectImage({ id: "a".repeat(32), crop: { left: -0.1, top: 0, right: 1, bottom: 1 } }, library))
      .rejects.toThrow(/0–1/);
    await expect(inspectImage({ id: "a".repeat(32), crop: { left: 0.8, top: 0, right: 0.2, bottom: 1 } }, library))
      .rejects.toThrow(/right > left/);
  });

  test.skipIf(!python)("crops to the requested window and reports original size", async () => {
    const r = await inspectImage(
      { id: "a".repeat(32), crop: { left: 0, top: 0, right: 1, bottom: 1 }, max_side: 0 },
      library, python,
    );
    expect(r.applied).toContain("crop");
    expect(r.width).toBe(1);
    expect(r.original_width).toBe(1);
    expect(r.copy).toContain(".prepared.png");
  });

  test.skipIf(!python)("downscales an oversized reference toward 1MP", async () => {
    // 造一张 1500×1500 的真图：超过 max_side=1024 就该被缩放
    const big = join(work, "big.png");
    await execFileP(python, ["-c", `
import sys
from PIL import Image
Image.new("RGB", (1500, 1500), (120, 140, 160)).save(sys.argv[1], format="PNG")
`, big]);
    const r = await inspectImage({ path: big, max_side: 1024 }, library, python);
    expect(r.applied).toContain("resize");
    expect(r.original_width).toBe(1500);
    expect(r.width).toBe(1024);
  });
});
