import { test, expect } from "vitest";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseLoraMeta, documented, loraMatches } from "../src/lora-meta.js";
import { listResources } from "../src/resources.js";
import { resolveConfig } from "../src/resolved-config.js";
import { resolveCombos } from "../src/lora-combos.js";
import { closeGalleryIndexes } from "../src/storage.js";

test("sidecar notes keep only well-formed fields", () => {
  const meta = parseLoraMeta({
    name: " 黏土风格 ",
    description: "黏土定格质感",
    use_cases: ["插画", 3, ""],
    trigger_words: ["clay style"],
    default_scale: 1,
    scale_range: [1.2, 0.4],
    modes: ["txt2img", "video"],
    exclusive: "yes",
    sha256: "ignored",
  });
  expect(meta).toEqual({
    name: "黏土风格",
    description: "黏土定格质感",
    use_cases: ["插画"],
    trigger_words: ["clay style"],
    default_scale: 1,
    modes: ["txt2img"],
  });
  expect(documented(meta)).toBe(true);
  expect(documented(parseLoraMeta({ name: "only a name" }))).toBe(false);
  expect(parseLoraMeta("not an object")).toEqual({});
  expect(parseLoraMeta({ default_scale: 3 })).toEqual({});
});

test("conflict entries match a LoRA by file stem or display name", () => {
  const lora = { path: "/l/turbo8_lora_step2500.safetensors", name: "Turbo 8" };
  expect(loraMatches("turbo8_lora_step2500", lora)).toBe(true);
  expect(loraMatches("turbo 8", lora)).toBe(true);
  expect(loraMatches("turbo8", lora)).toBe(true);
  expect(loraMatches("lo", lora)).toBe(false);
});

test("every LoRA root reads sidecar notes and reports broken ones", async () => {
  const dir = await mkdtemp(join(tmpdir(), "qwen-lora-meta-"));
  try {
    await mkdir(join(dir, "loras"), { recursive: true });
    await writeFile(join(dir, "loras", "clay-style.safetensors"), "clay");
    await writeFile(
      join(dir, "loras", "clay-style.json"),
      JSON.stringify({ name: "黏土风格", description: "黏土定格质感", exclusive: true }),
    );
    await writeFile(join(dir, "loras", "plain.safetensors"), "plain");
    await writeFile(join(dir, "loras", "broken.safetensors"), "broken");
    await writeFile(join(dir, "loras", "broken.json"), "{ not json");
    const catalog = await listResources(resolveConfig({ localMfluxDirectory: dir }));
    const loras = catalog.items.filter((r) => r.kind === "lora");
    expect(loras.find((r) => r.path?.endsWith("clay-style.safetensors"))).toMatchObject({
      name: "黏土风格",
      documented: true,
      meta: { description: "黏土定格质感", exclusive: true },
    });
    expect(loras.find((r) => r.path?.endsWith("plain.safetensors"))).toMatchObject({ documented: false, meta: {} });
    expect(catalog.warnings.join()).toContain("broken.json");
  } finally {
    closeGalleryIndexes();
    await rm(dir, { recursive: true, force: true });
  }
});

test("built-in combinations resolve to real paths or say what is missing", () => {
  const combos = resolveCombos([
    { id: "a", kind: "lora", name: "turbo8", bytes: 1, origin: "default", path: "/l/turbo8_lora.safetensors" },
    { id: "b", kind: "lora", name: "photo", bytes: 1, origin: "default", path: "/l/photo-aesthetics-v2.safetensors" },
  ]);
  const commercial = combos.find((c) => c.id === "commercial")!;
  expect(commercial).toMatchObject({
    available: true,
    lora_paths: ["/l/turbo8_lora.safetensors", "/l/photo-aesthetics-v2.safetensors"],
    lora_scales: [0.3, 0.5],
  });
  const clean = combos.find((c) => c.id === "clean")!;
  expect(clean.available).toBe(false);
  expect(clean.missing).toEqual(["casual-phone"]);
  expect(clean.trigger_words).toEqual(["lbxstyle"]);
  expect(combos.some((c) => c.id === "none")).toBe(false);
});
