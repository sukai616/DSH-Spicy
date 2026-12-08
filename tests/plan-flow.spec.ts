import { test, expect, vi } from "vitest";
vi.mock("@deepseek-ai/dsh-tools", () => ({ defineTool: (options: unknown) => options }));
import { mkdtemp, mkdir, writeFile, rm, realpath, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { registerTools } from "../src/tools.js";
import { registerConfirmGate } from "../src/confirm-gate.js";
import { confirmPlan, getPlan } from "../src/plans.js";
import { confirmFromPanel } from "../src/plan-tool.js";
import { readPanelDraft } from "../src/panel-draft.js";
import { closeGalleryIndexes } from "../src/storage.js";

/**
 * The whole agent path the user relies on, with only the MLX backend faked:
 * resources → propose → (gate asks) → user confirms on the card or in the panel
 * → qwen_generate_image(plan_id) runs without another prompt and queues exactly
 * the confirmed settings, then returns the image attachment.
 */
function safetensors(header: Record<string, unknown>) {
  const json = Buffer.from(JSON.stringify(header), "utf8"),
    size = Buffer.alloc(8);
  size.writeBigUInt64LE(BigInt(json.length));
  return Buffer.concat([size, json, Buffer.alloc(64)]);
}
const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=",
  "base64",
);

async function setup() {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "qwen-plan-flow-")));
  await mkdir(join(dir, "loras"), { recursive: true });
  const lora = join(dir, "loras", "watercolor.safetensors");
  await writeFile(lora, safetensors({ "transformer_blocks.0.img_mlp.out.lora_A.weight": { dtype: "F32", shape: [4, 4], data_offsets: [0, 64] } }));
  await writeFile(
    join(dir, "loras", "watercolor.json"),
    JSON.stringify({ name: "水彩", description: "水彩插画质感", trigger_words: ["wtrclr"], default_scale: 0.8, scale_range: [0.5, 1], modes: ["txt2img"] }),
  );
  const payloads: any[] = [];
  const worker = {
    directory: () => dir,
    mode: () => "local",
    transportConfig: () => ({ localMfluxDirectory: dir, agentConfirm: "advanced" }),
    referenceEditing: async () => ({ supported: true }),
    capabilities: async () => null,
    post: vi.fn(async (_path: string, value: any) => {
      payloads.push(value);
      await mkdir(join(dir, "images", value.id), { recursive: true });
      await writeFile(join(dir, "images", value.id, "job.json"), JSON.stringify({ ...value, status: "complete", started_at: 1 }));
      await writeFile(join(dir, "images", value.id, "image.png"), png);
    }),
  };
  const tools = new Map<string, any>();
  let hook: any;
  const ctx = {
    tools: { register: (tool: any) => tools.set(tool.name, tool) },
    on: (name: string, fn: unknown) => {
      if (name === "tools/pre-execute") hook = fn;
    },
    attachments: { saveImage: async () => ({ attachmentId: "img", mediaType: "image/png", bytes: png.length, width: 1, height: 1 }) },
  } as any;
  registerTools(ctx, worker as any);
  registerConfirmGate(ctx, worker as any);
  let n = 0,
    concluded = 0;
  /** What the DSH tool runtime does: pre-execute policy first, the body only on allow. */
  const call = async (name: string, args: Record<string, unknown>) => {
    const exec = { name, arguments: args, callId: `call-${++n}`, agent: { id: "qa" }, signal: new AbortController().signal, concludeTurn: () => concluded++ };
    const decision = await hook(exec, async () => ({ kind: "allow" }));
    if (decision.kind !== "allow") return { asked: true, text: decision.displayReason?.zh as string };
    return { asked: false, value: await tools.get(name).execute(args, exec) };
  };
  return { dir, lora, payloads, tools, call, concluded: () => concluded };
}

test("agent recommends, the user confirms on the card, and the confirmed settings generate an image", async () => {
  const f = await setup();
  try {
    const resources = JSON.parse((await f.call("qwen_image_plan", { action: "resources" })).value.result);
    expect(resources.environment).toMatchObject({ mode: "local", confirm_mode: "advanced" });
    expect(resources.loras[0]).toMatchObject({ name: "水彩", documented: true, default_scale: 0.8 });

    // Hand-written advanced settings are not run silently.
    const direct = await f.call("qwen_generate_image", { prompt: "湖边小屋", lora_paths: [f.lora], lora_scales: [0.8] });
    expect(direct.asked).toBe(true);
    expect(direct.text).toContain("水彩 @0.8");
    expect(f.payloads).toHaveLength(0);

    const proposed = await f.call("qwen_image_plan", {
      action: "propose",
      title: "湖边小屋",
      options: [
        { label: "方案A · 水彩", reason: "库里有水彩 LoRA", prompt: "wtrclr, 湖边小屋，清晨薄雾", lora_paths: [f.lora], lora_scales: [0.8], width: 1216, height: 896 },
        { label: "方案B · 不用 LoRA", reason: "对照", prompt: "湖边小屋，清晨薄雾，水彩画", width: 1216, height: 896 },
        { label: "方案C · 网上的 LoRA", reason: "更细腻", prompt: "湖边小屋", download: { name: "watercolor-pro", url: "https://huggingface.co/a/b/blob/main/w.safetensors" } },
      ],
    });
    const plan = JSON.parse(proposed.value.result);
    expect(plan).toMatchObject({ card: true, status: "pending" });
    expect(f.concluded()).toBe(1); // the agent's turn ends and waits for the user
    expect(f.tools.get("qwen_image_plan").output.presentationMeta({}, proposed.value)).toMatchObject({ kind: "qwen-studio-plan", plan_id: plan.plan_id });
    expect(plan.options[0].warnings).toEqual([]);
    expect(plan.options[2].summary[0]).toContain("需要先下载 LoRA");

    // Before the user confirms, running the plan still asks.
    expect((await f.call("qwen_generate_image", { plan_id: plan.plan_id, option: 0 })).asked).toBe(true);

    // The card's "用这个方案" button → POST /plan {action:"confirm"} → confirmPlan.
    await confirmPlan(f.dir, plan.plan_id, 0, "card");
    const run = await f.call("qwen_generate_image", { plan_id: plan.plan_id });
    expect(run.asked).toBe(false);
    expect(run.value.attachment).toMatchObject({ attachmentId: "img" });
    expect(f.payloads.at(-1)).toMatchObject({ prompt: "wtrclr, 湖边小屋，清晨薄雾", width: 1216, height: 896, lora_paths: [f.lora], lora_scales: [0.8], steps: 8 });
    expect((await getPlan(f.dir, plan.plan_id))!.job_ids).toEqual([run.value.id]);

    // The confirmed plan cannot be widened by the agent.
    await expect(f.tools.get("qwen_generate_image").execute({ plan_id: plan.plan_id, lora_scales: [2] }, { callId: "x", signal: new AbortController().signal })).rejects.toThrow("不要再传其他参数");
  } finally {
    closeGalleryIndexes();
    await rm(f.dir, { recursive: true, force: true });
  }
});

test("the user adjusts the plan in the panel and 确认方案并完成 makes the agent generate the adjusted settings", async () => {
  const f = await setup();
  try {
    const proposed = await f.call("qwen_image_plan", {
      action: "propose",
      options: [{ label: "方案A", reason: "水彩", prompt: "wtrclr, 山间小路", lora_paths: [f.lora], lora_scales: [0.8] }],
    });
    const plan = JSON.parse(proposed.value.result);
    await f.call("qwen_image_plan", { action: "to_panel", plan_id: plan.plan_id });
    const state = (await readPanelDraft(f.dir))!;
    expect(state).toMatchObject({ from: "agent", pending_plan: { id: plan.plan_id, option: 0 } });
    expect(state.draft.loras[0]).toMatchObject({ name: "水彩", scale: 0.8 });

    // User lowers the weight and switches to 16:9 in the panel, then confirms there.
    const adjusted = { ...state.draft, size: "1376x768", loras: [{ ...state.draft.loras[0]!, scale: 0.6 }] };
    await confirmFromPanel({ directory: () => f.dir, mode: () => "local", transportConfig: () => ({ localMfluxDirectory: f.dir }), referenceEditing: async () => ({ supported: true }), capabilities: async () => null } as any, plan.plan_id, 0, adjusted);
    expect((await readPanelDraft(f.dir))!.pending_plan).toBeUndefined();

    const run = await f.call("qwen_generate_image", { plan_id: plan.plan_id });
    expect(run.asked).toBe(false);
    expect(f.payloads.at(-1)).toMatchObject({ prompt: "wtrclr, 山间小路", width: 1376, height: 768, lora_scales: [0.6] });

    // "按面板设置出图" reads the same mirrored draft.
    const panel = JSON.parse((await f.call("qwen_image_plan", { action: "from_panel" })).value.result);
    expect(panel.settings).toMatchObject({ width: 1376, height: 768, lora_scales: [0.6] });
    expect(JSON.parse(await readFile(join(f.dir, "state", "plans.json"), "utf8")).items[0].confirmed_by).toBe("panel");
  } finally {
    closeGalleryIndexes();
    await rm(f.dir, { recursive: true, force: true });
  }
});
