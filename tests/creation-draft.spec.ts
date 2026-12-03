import { test, expect } from "vitest";
import {
  ASPECT_RATIOS,
  DEFAULT_TIER,
  SIZE_TIERS,
  draftDefaults,
  generationPayload,
  normalizeSize,
  ratioForSize,
  reuseDraft,
  sizeForRatio,
} from "../src/client/creation-draft.js";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AdvancedSettings } from "../src/client/advanced-settings.js";
const base = { ...draftDefaults, prompt: "A ceramic teapot", size: "512x512" };
test("advanced creation sends the same plugin parameters and does not silently discard incomplete combinations", () => {
  const draft = {
    ...base,
    loras: [
      {
        path: "/assets/style.safetensors",
        name: "style.safetensors",
        scale: 0.8,
      },
    ],
    controlId: "a".repeat(32),
    controlEnabled: true,
    controlStrength: 0.8,
    maskSourceId: "b".repeat(32),
    maskEnabled: true,
    maskId: "c".repeat(32),
  };
  const payload = generationPayload(draft, false, "d".repeat(32));
  expect(payload).toMatchObject({
    lora_paths: ["/assets/style.safetensors"],
    lora_scales: [0.8],
    lora_names: ["style.safetensors"],
    controlnet_image_id: draft.controlId,
    controlnet_strength: 0.8,
    source_image_id: draft.maskSourceId,
    mask_image_id: draft.maskId,
  });
  expect(payload).not.toHaveProperty("change_strength");
  expect(() =>
    generationPayload({ ...draft, maskId: "" }, false, "id"),
  ).toThrow("蒙版");
  expect(() =>
    generationPayload(
      { ...draft, maskEnabled: false, sourceId: "b".repeat(32) },
      false,
      "id",
    ),
  ).toThrow("同时使用");
  expect(() => generationPayload(draft, true, "id")).toThrow("仅支持本地");
});
test("multi-reference edit sends source_image_ids and rejects illegal combinations", () => {
  const person = "a".repeat(32), garment = "b".repeat(32), third = "c".repeat(32);
  const draft = {
    ...base,
    sourceId: person,
    additionalSourceIds: [garment],
    additionalSourceNames: ["garment"],
    referenceMode: "edit" as const,
  };
  const payload = generationPayload(draft, false, "d".repeat(32));
  expect(payload).toMatchObject({ source_image_ids: [person, garment], reference_mode: "edit" });
  expect(payload).not.toHaveProperty("source_image_id");
  expect(payload).not.toHaveProperty("change_strength");
  expect(() => generationPayload({ ...draft, referenceMode: "variation" }, false, "id")).toThrow("多图");
  expect(() => generationPayload({ ...draft, maskEnabled: true, maskId: third, maskSourceId: person }, false, "id")).toThrow("多图");
  expect(() => generationPayload({ ...draft, additionalSourceIds: Array(8).fill(garment) }, false, "id")).toThrow("最多");
});

test("disabled effects retain their selections without leaking into plain generation", () => {
  const payload = generationPayload(
    {
      ...base,
      loras: [
        {
          path: "/style.safetensors",
          name: "style",
          scale: 0.8,
          enabled: false,
        },
      ],
      controlId: "a".repeat(32),
      maskSourceId: "b".repeat(32),
      maskId: "c".repeat(32),
    },
    false,
    "id",
  );
  expect(payload).not.toHaveProperty("lora_paths");
  expect(payload).not.toHaveProperty("controlnet_image_id");
  expect(payload).not.toHaveProperty("source_image_id");
  expect(payload).not.toHaveProperty("mask_image_id");
});
test("reuse restores advanced selections and reference variations clear obsolete control/mask associations", () => {
  const job = {
    id: "d".repeat(32),
    prompt: "A tree",
    width: 512,
    height: 512,
    steps: 4,
    seed: 42,
    status: "complete",
    started_at: 1,
    source_image_id: "a".repeat(32),
    mask_image_id: "b".repeat(32),
    controlnet_image_id: "c".repeat(32),
    controlnet_strength: 0.8,
    lora_paths: ["/assets/weight.safetensors"],
    lora_names: ["style.safetensors"],
    lora_scales: [0.7],
  };
  const reused = reuseDraft(job, false);
  expect(reused).toMatchObject({
    sourceId: "",
    maskSourceId: job.source_image_id,
    maskEnabled: true,
    controlEnabled: true,
    loras: [{ name: "style.safetensors", scale: 0.7 }],
  });
  expect(reuseDraft(job, true)).toMatchObject({
    sourceId: job.id,
    maskEnabled: false,
    controlEnabled: false,
    maskSourceId: "",
  });
});
test("advanced settings expose native file inputs and preserve the DSH vocabulary", () => {
  const html = renderToStaticMarkup(
    createElement(AdvancedSettings, {
      draft: base,
      update: () => {},
      remote: false,
      ready: true,
      close: () => {},
    }),
  );
  expect(html).toContain('aria-label="高级生成设置"');
  expect((html.match(/type="file"/g) || []).length).toBe(6);
  for (const text of [
    "添加 LoRA 文件",
    "选择控制图",
    "选择重绘原图",
    "选择蒙版",
    "白色：重新生成",
    "黑色：保留原图",
    "完成设置",
  ])
    expect(html).toContain(text);
});

test("sampling controls survive reuse and incompatible local/remote combinations fail before submission", () => {
  const d = {
    ...base,
    negativePrompt: "blur",
    guidance: 1,
    scheduler: "seedvr2_euler" as const,
  };
  expect(generationPayload(d, false, "id")).toMatchObject({
    negative_prompt: "blur",
    guidance: 1,
    scheduler: "seedvr2_euler",
  });
  expect(() => generationPayload(d, true, "id")).toThrow("远程");
  expect(() =>
    generationPayload(
      { ...d, controlEnabled: true, controlId: "a".repeat(32) },
      false,
      "id",
    ),
  ).toThrow("linear");
  const job = {
    id: "a".repeat(32),
    prompt: "A tree",
    status: "complete",
    started_at: 1,
    width: 512,
    height: 512,
    steps: 20,
    seed: 2,
    negative_prompt: "blur",
    guidance: 2.5,
    scheduler: "flow_match_euler_discrete" as const,
  };
  expect(reuseDraft(job, false)).toMatchObject({
    negativePrompt: "blur",
    guidance: 2.5,
    scheduler: "flow_match_euler_discrete",
  });
});


test("native reference edit is explicit, roundtrips results and leaves legacy strength presets unchanged", () => {
  const sourceId = "a".repeat(32);
  const edit = generationPayload({ ...base, sourceId, referenceMode: "edit" }, false, "id");
  expect(edit).toMatchObject({ source_image_id: sourceId, reference_mode: "edit", steps: 8 });
  expect(edit).not.toHaveProperty("change_strength");
  expect(generationPayload({ ...base, sourceId }, false, "id")).toMatchObject({ change_strength: .45 });
  expect(() => generationPayload({ ...base, sourceId, referenceMode: "edit", scheduler: "seedvr2_euler" }, false, "id")).toThrow("linear");
  expect(reuseDraft({ ...edit, id: sourceId, status: "complete", started_at: 1, seed: 1 } as any, false)).toMatchObject({ referenceMode: "edit" });
  const html = renderToStaticMarkup(createElement(AdvancedSettings, { draft: { ...base, sourceId, referenceMode: "edit" }, update() {}, remote: false, nativeEdit: true, ready: true, close() {} }));
  expect(html).toContain("按指令编辑"); expect(html).not.toContain('aria-label="高级变化幅度"');
});

test("advanced settings expose the multi-reference picker only in native edit mode", () => {
  const props = { update: () => {}, remote: false, ready: true, close: () => {} };
  const html = renderToStaticMarkup(createElement(AdvancedSettings, {
    ...props,
    draft: { ...base, sourceId: "a".repeat(32), referenceMode: "edit" as const },
  }));
  expect(html).toContain("多图参考");
  expect(html).toContain("添加服装/物品参考");
  const variation = renderToStaticMarkup(createElement(AdvancedSettings, {
    ...props,
    draft: { ...base, sourceId: "a".repeat(32), referenceMode: "variation" as const },
  }));
  expect(variation).not.toContain("多图参考");
});

test("every offered size belongs to exactly one aspect ratio, so the ratio is always selected", () => {
  for (const ratio of ASPECT_RATIOS) {
    for (const size of ratio.sizes) {
      // 尺寸必须落在自己比例的阶梯里，且归一化不改变它。
      expect(ratioForSize(size).label).toBe(ratio.label);
      expect(normalizeSize(ratio, size)).toBe(size);
      const [w = 0, h = 0] = size.split("x").map(Number);
      // 必须是 32 的倍数：原生参考编辑（reference_mode=edit）硬性要求宽高都是 32 倍数，
      // 只满足 16 倍数会让该功能在提交时报「需要 linear、32的倍数尺寸」。
      expect(w % 32).toBe(0);
      expect(h % 32).toBe(0);
      expect(w).toBeGreaterThanOrEqual(256);
      expect(h).toBeGreaterThanOrEqual(256);
      expect(w).toBeLessThanOrEqual(4096);
      expect(h).toBeLessThanOrEqual(4096);
    }
  }
});

test("switching aspect ratio keeps the tier and never leaves the size outside the ratio", () => {
  for (const ratio of ASPECT_RATIOS) {
    for (const other of ASPECT_RATIOS) {
      for (const size of ratio.sizes) {
        const next = normalizeSize(other, size);
        expect(other.sizes).toContain(next);
        expect(ratioForSize(next).label).toBe(other.label);
      }
    }
  }
});

test("legacy sizes outside the ladder fall back to the nearest ratio instead of clearing every button", () => {
  // 旧草稿与历史任务里可能出现这些尺寸，以前会让所有比例按钮都不高亮。
  const legacy = ["512x512", "1024x1536", "1024x1792", "2048x2048", "2560x2560", "1536x2048", "1344x768"];
  for (const size of legacy) {
    const ratio = ratioForSize(size);
    const normalized = normalizeSize(ratio, size);
    expect(ratio.sizes).toContain(normalized);
    expect(ratioForSize(normalized).label).toBe(ratio.label);
  }
  expect(ratioForSize("512x512").label).toBe("1:1");
  expect(ratioForSize("2048x2048").label).toBe("1:1");
  expect(ratioForSize("2560x2560").label).toBe("1:1");
  // 2:3 现在在官方七档里，1024x1536 精确命中它。
  expect(ratioForSize("1024x1536").label).toBe("2:3");
  expect(ratioForSize("1536x2048").label).toBe("3:4");
  expect(ratioForSize("1024x1280").label).toBe("3:4");
  expect(ratioForSize("1344x768").label).toBe("16:9");
});

test("reusing a job normalizes its historical size into a real ladder entry", () => {
  const job = {
    ...({ width: 1024, height: 1536, prompt: "p", seed: 1, steps: 8 } as never),
  } as never;
  const reused = reuseDraft(job, false);
  expect(reused.size).toBeDefined();
  expect(ratioForSize(reused.size!).sizes).toContain(reused.size!);
});

test("the top tier stays identical to the checkpoint's official aspect-ratio presets", () => {
  // 官方值来自 ~/qwen-image-2.1-turbo/README.md 的 Supported Aspect Ratios。
  // 这些数不是精确比例（16:9 实为 43:24），是 16 像素对齐的近似值，不要改成数学精确比例。
  const official: Record<string, string> = {
    "1:1": "2048x2048",
    "4:3": "2400x1792",
    "3:4": "1792x2400",
    "3:2": "2528x1696",
    "2:3": "1696x2528",
    "16:9": "2752x1536",
    "9:16": "1536x2752",
  };
  for (const [label, size] of Object.entries(official)) {
    const ratio = ASPECT_RATIOS.find((r) => r.label === label);
    expect(ratio, `缺少官方比例 ${label}`).toBeDefined();
    expect(ratio!.sizes.at(-1)).toBe(size);
  }
  // 官方只有这七档，多一个少一个都算偏离预设。
  expect(ASPECT_RATIOS).toHaveLength(7);
});

test("default size is the middle tier so a new draft does not start on a 40-minute render", () => {
  expect(SIZE_TIERS[DEFAULT_TIER]).toBe("中档");
  const ratio = ratioForSize(draftDefaults.size);
  expect(ratio.sizes[DEFAULT_TIER]).toBe(draftDefaults.size);
  // 每个比例的中档都必须真的存在，且面积明显小于官方档。
  for (const r of ASPECT_RATIOS) {
    const [mw = 0, mh = 0] = r.sizes[DEFAULT_TIER]!.split("x").map(Number);
    const [ow = 0, oh = 0] = r.sizes.at(-1)!.split("x").map(Number);
    expect(mw * mh).toBeLessThan(ow * oh);
  }
});

test("text encoder defaults to full and travels with the local payload", () => {
  // 默认必须是 full：small 只对英文可靠、数字会错，不能作为默认降级。
  expect(draftDefaults.textEncoder).toBe("full");
  const base = { ...draftDefaults, prompt: "a red teapot", size: "896x1216" };
  expect(generationPayload(base, false, "id").text_encoder).toBe("full");
  // small 只在显式选择时才发送。
  expect(generationPayload({ ...base, textEncoder: "small" }, false, "id").text_encoder).toBe("small");
  // 远程模式不带本机编码器档位。
  expect(generationPayload({ ...base, textEncoder: "small" }, true, "id").text_encoder).toBeUndefined();
});

test("reusing a job keeps its encoder tier instead of silently downgrading", () => {
  const make = (text_encoder?: "full" | "small") => ({
    width: 896, height: 1216, prompt: "p", seed: 1, steps: 8, text_encoder,
  });
  expect(reuseDraft(make("small") as never, false).textEncoder).toBe("small");
  expect(reuseDraft(make("full") as never, false).textEncoder).toBe("full");
  // 历史任务没有该字段时按 full，不能猜成 small。
  expect(reuseDraft(make(undefined) as never, false).textEncoder).toBe("full");
});

test("panel draft can submit a cast instead of hand-picked images", () => {
  const base = {
    ...draftDefaults,
    prompt: "她跪在浴室门口",
    castId: "g0abc",
    castLabel: "德妮",
  };
  const payload = generationPayload(base, false, "id1") as any;
  expect(payload.cast).toBe("g0abc");
  expect(payload.source_image_id).toBeUndefined();
  expect(payload.source_image_ids).toBeUndefined();
  expect(payload.reference_mode).toBeUndefined();
  expect(payload.prompt).toBe("她跪在浴室门口");
});

test("cast mode refuses a hand-picked reference image", () => {
  const base = {
    ...draftDefaults,
    prompt: "x",
    castId: "g0abc",
    sourceId: "a".repeat(32),
  };
  expect(() => generationPayload(base, false, "id")).toThrow(/不要再手动选择/);
});

test("cast mode still allows overriding LoRA and size explicitly", () => {
  const base = {
    ...draftDefaults,
    prompt: "x",
    castId: "g0abc",
    size: "768x1376",
    loras: [{ path: "/tmp/a.safetensors", name: "a", scale: 0.7, enabled: true }],
  };
  const payload = generationPayload(base, false, "id") as any;
  expect(payload.cast).toBe("g0abc");
  expect(payload.lora_paths).toEqual(["/tmp/a.safetensors"]);
  expect([payload.width, payload.height]).toEqual([768, 1376]);
});
