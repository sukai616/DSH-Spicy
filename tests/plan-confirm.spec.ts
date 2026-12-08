import { test, expect, vi } from "vitest";
vi.mock("@deepseek-ai/dsh-tools", () => ({ defineTool: (options: unknown) => options }));
import { mkdtemp, mkdir, writeFile, rm, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { advancedSettings, analyzeGeneration, type CheckEnvironment } from "../src/plan-check.js";
import type { Resource } from "../src/resources.js";
import {
  cancelPlan,
  confirmPlan,
  createPlan,
  getPlan,
  planArguments,
  planConfirmed,
  PLAN_TTL_MS,
} from "../src/plans.js";
import { gateDecision, registerConfirmGate, requireGate } from "../src/confirm-gate.js";
import { closeGalleryIndexes } from "../src/storage.js";
import { panelDraft, readPanelDraft, writePanelDraft } from "../src/panel-draft.js";
import { draftDefaults } from "../src/client/creation-draft.js";
import { argsFromDraft, draftFromArgs } from "../src/plan-tool.js";

const lora = (name: string, path: string, meta: Resource["meta"] = {}): Resource => ({
  id: "lora-" + name,
  kind: "lora",
  name,
  bytes: 1,
  origin: "default",
  path,
  meta,
  documented: Boolean(meta.description),
});
const env = (catalog: Resource[], local = true): CheckEnvironment => ({
  local,
  plainRemote: false,
  edit: { supported: true },
  catalog,
  loraPaths: new Map(catalog.filter((r) => r.path).map((r) => [r.path!, r.path!])),
});

test("advanced settings are what the confirmation mode asks about", () => {
  expect(advancedSettings({ prompt: "x", width: 896, steps: 8, guidance: 1, scheduler: "linear" })).toEqual([]);
  expect(advancedSettings({ prompt: "x", cast: "角色A" })).toEqual([]);
  expect(advancedSettings({ prompt: "x", lora_paths: ["/l/a.safetensors"], mask_image_id: "m", steps: 12 })).toEqual([
    "LoRA",
    "局部重绘",
    "采样步数",
  ]);
});

test("the check explains the request and warns from the LoRA notes", () => {
  const skin = lora("干净美颜", "/l/casual-phone.safetensors", {
    description: "平滑干净的皮肤",
    trigger_words: ["lbxstyle"],
    scale_range: [0.3, 0.6],
    modes: ["txt2img"],
    exclusive: true,
  });
  const other = lora("turbo8", "/l/turbo8.safetensors");
  const args = {
    prompt: "化妆品广告，模特微笑",
    lora_paths: [skin.path!, other.path!],
    lora_scales: [0.9, 0.5],
  };
  const check = analyzeGeneration(args, args, env([skin, other]));
  expect(check.errors).toEqual([]);
  expect(check.summary).toContain("模式：文生图");
  expect(check.summary).toContain("尺寸：896×1216");
  expect(check.summary.join("\n")).toContain("干净美颜 @0.9（平滑干净的皮肤）");
  const warnings = check.warnings.join("\n");
  expect(warnings).toContain("lbxstyle");
  expect(warnings).toContain("推荐范围 0.3–0.6");
  expect(warnings).toContain("单独使用");
  expect(warnings).toContain("turbo8 没有说明文件");
  expect(check.advanced).toEqual(["LoRA"]);
});

test("the check rejects what the backend or the library cannot do", () => {
  const args = {
    prompt: "x",
    negative_prompt: "blur",
    guidance: 3,
    lora_paths: ["/l/missing.safetensors"],
    controlnet_image_id: "c".repeat(32),
  };
  const check = analyzeGeneration(args, args, env([]));
  const errors = check.errors.join("\n");
  expect(errors).toContain("负向提示词");
  expect(errors).toContain("CFG 只能是 1");
  expect(errors).toContain("LoRA 不在资源库");
  expect(errors).toContain("控制图");
  const edit = { prompt: "x", source_image_id: "s".repeat(32), reference_mode: "edit", width: 900 };
  const editCheck = analyzeGeneration(edit, edit, { ...env([]), edit: { supported: false, reason: "缺视觉组件" } });
  expect(editCheck.errors.join("\n")).toContain("缺视觉组件");
});

test("plans are confirmed only by the user side and cannot be widened", async () => {
  const dir = await mkdtemp(join(tmpdir(), "qwen-plans-"));
  try {
    const plan = await createPlan(dir, "产品图", [
      { label: "方案A", reason: "锐利", args: { prompt: "a" }, summary: [], warnings: [] },
      { label: "方案B", reason: "不用 LoRA", args: { prompt: "b" }, summary: [], warnings: [] },
    ]);
    expect(planConfirmed(plan, undefined)).toBe(false);
    expect(() => planArguments(plan, { plan_id: plan.id })).toThrow("选项");
    expect(planArguments(plan, { plan_id: plan.id, option: 1 }).args).toEqual({ prompt: "b" });
    expect(() => planArguments(plan, { plan_id: plan.id, option: 0, lora_paths: ["/x"] })).toThrow("不要再传其他参数");

    const confirmed = await confirmPlan(dir, plan.id, 1, "card");
    expect(confirmed).toMatchObject({ status: "confirmed", chosen: 1, confirmed_by: "card" });
    expect(planConfirmed(confirmed, undefined)).toBe(true);
    expect(planConfirmed(confirmed, 0)).toBe(false);
    expect(planConfirmed(confirmed, 1, Date.now() + PLAN_TTL_MS + 1)).toBe(false);
    expect(planArguments(confirmed, { plan_id: plan.id }).index).toBe(1);

    await cancelPlan(dir, plan.id);
    const cancelled = (await getPlan(dir, plan.id))!;
    expect(() => planArguments(cancelled, { plan_id: plan.id })).toThrow("已取消");
    await expect(confirmPlan(dir, plan.id, 0, "card")).rejects.toThrow("已取消");
    expect(await getPlan(dir, "not-an-id")).toBeUndefined();

    const web = await createPlan(dir, "网上找到的 LoRA", [
      {
        label: "方案A · 下载新 LoRA",
        reason: "库里没有水彩风格",
        download: { name: "watercolor", url: "https://huggingface.co/a/b/resolve/main/w.safetensors" },
        args: { prompt: "水彩风景" },
        summary: [],
        warnings: [],
      },
    ]);
    await confirmPlan(dir, web.id, 0, "card");
    const stored = (await getPlan(dir, web.id))!;
    expect(() => planArguments(stored, { plan_id: web.id })).toThrow("qwen_image_import");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

async function gateFixture(agentConfirm: "off" | "advanced" | "always") {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "qwen-gate-")));
  await mkdir(join(dir, "loras"), { recursive: true });
  await writeFile(join(dir, "loras", "style.safetensors"), "style");
  const worker = {
    transportConfig: () => ({ agentConfirm, localMfluxDirectory: dir }),
    mode: () => "local",
    directory: () => dir,
    referenceEditing: async () => ({ supported: true }),
    capabilities: async () => null,
  } as any;
  return { dir, worker, loraPath: join(dir, "loras", "style.safetensors") };
}

test("the gate asks for advanced calls, passes plain ones and confirmed plans", async () => {
  const f = await gateFixture("advanced");
  try {
    expect((await gateDecision(f.worker, "qwen_generate_image", { prompt: "a tree" })).ask).toBe(false);
    const advanced = await gateDecision(f.worker, "qwen_generate_image", {
      prompt: "a tree",
      lora_paths: [f.loraPath],
      lora_scales: [0.8],
    });
    expect(advanced.ask).toBe(true);
    expect(advanced.text).toContain("style.safetensors @0.8");

    const plan = await createPlan(f.dir, "测试", [
      { label: "方案A", reason: "", args: { prompt: "a tree", lora_paths: [f.loraPath] }, summary: ["LoRA：style"], warnings: [] },
    ]);
    expect((await gateDecision(f.worker, "qwen_generate_image", { plan_id: plan.id })).ask).toBe(true);
    await confirmPlan(f.dir, plan.id, 0, "card");
    expect((await gateDecision(f.worker, "qwen_generate_image", { plan_id: plan.id })).ask).toBe(false);

    const batch = await gateDecision(f.worker, "qwen_image_batch", { jobs: [{ prompt: "a" }, { prompt: "b", mask_image_id: "m".repeat(32) }] });
    expect(batch.ask).toBe(true);
    expect(batch.text).toContain("批量提交 2 个任务");
  } finally {
    closeGalleryIndexes();
    await rm(f.dir, { recursive: true, force: true });
  }
});

test("the tool body refuses an advanced call the gate never saw", async () => {
  const f = await gateFixture("advanced");
  try {
    const args = { prompt: "a tree", lora_paths: [f.loraPath] };
    await expect(requireGate(f.worker, "qwen_generate_image", args, "unseen")).rejects.toThrow("确认");
    await expect(requireGate(f.worker, "qwen_generate_image", { prompt: "a tree" }, "plain")).resolves.toBeUndefined();

    let listener: any;
    registerConfirmGate({ on: (name: string, fn: unknown) => { if (name === "tools/pre-execute") listener = fn; } } as any, f.worker);
    const decision = await listener(
      { name: "qwen_generate_image", arguments: args, callId: "seen" },
      async () => ({ kind: "allow" }),
    );
    expect(decision).toMatchObject({ kind: "ask" });
    expect(decision.reason).toContain("qwen_image_plan");
    expect(decision.displayReason.zh).toContain("style.safetensors");
    await expect(requireGate(f.worker, "qwen_generate_image", args, "seen")).resolves.toBeUndefined();
    // Other tools and other policies' denials pass through untouched.
    expect(await listener({ name: "read_file", arguments: {}, callId: "x" }, async () => ({ kind: "allow" }))).toEqual({ kind: "allow" });
    expect(await listener({ name: "qwen_generate_image", arguments: args, callId: "y" }, async () => ({ kind: "deny", reason: "no" })))
      .toEqual({ kind: "deny", reason: "no" });
  } finally {
    closeGalleryIndexes();
    await rm(f.dir, { recursive: true, force: true });
  }
});

test("confirmation off restores direct generation; always asks for everything", async () => {
  const off = await gateFixture("off"),
    always = await gateFixture("always");
  try {
    const args = { prompt: "a tree", lora_paths: [off.loraPath] };
    expect((await gateDecision(off.worker, "qwen_generate_image", args)).ask).toBe(false);
    await expect(requireGate(off.worker, "qwen_generate_image", args, "z")).resolves.toBeUndefined();
    expect((await gateDecision(always.worker, "qwen_generate_image", { prompt: "a tree" })).ask).toBe(true);
  } finally {
    closeGalleryIndexes();
    await rm(off.dir, { recursive: true, force: true });
    await rm(always.dir, { recursive: true, force: true });
  }
});

test("the panel draft mirror keeps an agent plan pending until the user settles it", async () => {
  const f = await gateFixture("advanced");
  try {
    expect(() => panelDraft({ ...draftDefaults, remoteApiKey: "secret" })).toThrow();
    expect(await readPanelDraft(f.dir)).toBeNull();
    const { draft } = await draftFromArgs(f.worker, {
      prompt: "产品主图",
      lora_paths: [f.loraPath],
      lora_scales: [0.5],
      width: 1216,
      height: 896,
    });
    expect(draft).toMatchObject({ prompt: "产品主图", size: "1216x896" });
    expect(draft.loras).toEqual([{ path: f.loraPath, name: "style.safetensors", scale: 0.5, enabled: true }]);

    await writePanelDraft(f.dir, draft, { from: "agent", pendingPlan: { id: "a".repeat(32), option: 0, label: "方案A" } });
    await writePanelDraft(f.dir, { ...draft, prompt: "产品主图，白底" }, { from: "panel" });
    const state = (await readPanelDraft(f.dir))!;
    expect(state).toMatchObject({ revision: 2, from: "panel", pending_plan: { label: "方案A" } });
    expect(state.draft.prompt).toBe("产品主图，白底");
    await writePanelDraft(f.dir, state.draft, { from: "panel", pendingPlan: null });
    expect((await readPanelDraft(f.dir))!.pending_plan).toBeUndefined();

    const args = await argsFromDraft(f.worker, state.draft);
    expect(args).toMatchObject({ prompt: "产品主图，白底", width: 1216, height: 896, lora_paths: [f.loraPath], lora_scales: [0.5] });
    expect(args).not.toHaveProperty("lora_names");
    expect(args).not.toHaveProperty("seed");
  } finally {
    closeGalleryIndexes();
    await rm(f.dir, { recursive: true, force: true });
  }
});

test("local check warns about non-8 steps and small encoder in forced-full modes", () => {
  const steps = { prompt: "x", steps: 20 };
  expect(analyzeGeneration(steps, steps, env([])).warnings.join("\n")).toContain("固定 8 步");
  const edit = { prompt: "x", source_image_id: "s".repeat(32), reference_mode: "edit", text_encoder: "small" };
  expect(analyzeGeneration(edit, edit, env([])).warnings.join("\n")).toContain("small 不生效");
  const plain = { prompt: "x", text_encoder: "small" };
  expect(analyzeGeneration(plain, plain, env([])).warnings.join("\n")).not.toContain("small 不生效");
  expect(analyzeGeneration(plain, plain, env([])).warnings.join("\n")).not.toContain("仅英文可靠");
  const zh = { prompt: "红色灯笼，写着 2026", text_encoder: "small" };
  expect(analyzeGeneration(zh, zh, env([])).warnings.join("\n")).toContain("仅英文可靠");
  const zhFull = { prompt: "红色灯笼" };
  expect(analyzeGeneration(zhFull, zhFull, env([])).warnings.join("\n")).not.toContain("仅英文可靠");
});
