import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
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
