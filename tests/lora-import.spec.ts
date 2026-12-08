import { test, expect } from "vitest";
import { mkdtemp, writeFile, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dispositionName, inspectLora, judgeLoraKeys, normalizeLoraURL } from "../src/lora-import.js";
import { importAsset } from "../src/assets.js";
import { parseLoraMeta, writeLoraNotes } from "../src/lora-meta.js";
import { gateDecision } from "../src/confirm-gate.js";

function safetensors(header: Record<string, unknown>, data = Buffer.alloc(64)) {
  const json = Buffer.from(JSON.stringify(header), "utf8");
  const size = Buffer.alloc(8);
  size.writeBigUInt64LE(BigInt(json.length));
  return Buffer.concat([size, json, data]);
}
const tensor = { dtype: "F32", shape: [4, 4], data_offsets: [0, 64] };
async function* chunks(data: Buffer) {
  yield data;
}

test("model-site addresses become download addresses; other hosts are refused", () => {
  expect(normalizeLoraURL("https://huggingface.co/a/b/blob/main/x.safetensors").url.href).toBe(
    "https://huggingface.co/a/b/resolve/main/x.safetensors",
  );
  expect(normalizeLoraURL("https://hf-mirror.com/a/b/resolve/main/sub/y.safetensors?download=true")).toMatchObject({
    name: "y.safetensors",
  });
  expect(normalizeLoraURL("https://civitai.com/models/1662740/lenovo?modelVersionId=3349565").url.href).toBe(
    "https://civitai.com/api/download/models/3349565",
  );
  expect(normalizeLoraURL("https://www.modelscope.cn/models/a/b/file/view/master/z.safetensors").url.pathname).toBe(
    "/models/a/b/resolve/master/z.safetensors",
  );
  expect(() => normalizeLoraURL("https://example.com/a.safetensors")).toThrow("Hugging Face");
  expect(() => normalizeLoraURL("http://huggingface.co/a/b/resolve/main/x.safetensors")).toThrow("https");
  expect(() => normalizeLoraURL("https://huggingface.co/a/b")).toThrow(".safetensors");
  expect(() => normalizeLoraURL("https://civitai.com/models/1662740")).toThrow("modelVersionId");
  expect(dispositionName('attachment; filename="lenovo_qwen21.safetensors"')).toBe("lenovo_qwen21.safetensors");
  expect(dispositionName("attachment; filename*=UTF-8''%E9%BB%8F%E5%9C%9F.safetensors")).toBe("黏土.safetensors");
});

test("layer names identify LoRAs made for other base models", () => {
  const ok = judgeLoraKeys(["diffusion_model.transformer_blocks.0.img_mlp.gate_up.lora_A.weight"], {
    ss_base_model_version: "qwen_image_2",
  });
  expect(ok).toEqual({ errors: [], warnings: [] });
  expect(judgeLoraKeys(["transformer_blocks.0.txt_mlp.net.0.proj.lora_A.weight"], {}).errors.join()).toContain("旧版 Qwen-Image");
  expect(judgeLoraKeys(["transformer.double_blocks.0.img_attn.qkv.lora_A.weight"], {}).errors.join()).toContain("Flux");
  expect(judgeLoraKeys(["lora_unet_down_blocks_0_attentions_0.lora_down.weight"], {}).errors.join()).toContain("SDXL");
  expect(judgeLoraKeys(["lora_A.weight"], {}).warnings.join()).toContain("小图试");
  expect(
    judgeLoraKeys(["transformer_blocks.0.attn.to_k.lora_A.weight"], { base_model: "Qwen/Qwen-Image-Edit-2509" }).warnings.join(),
  ).toContain("2509");
});

test("imports refuse incompatible LoRAs and keep notes on re-import", async () => {
  const dir = await mkdtemp(join(tmpdir(), "qwen-lora-import-"));
  try {
    const old = safetensors({ "transformer_blocks.0.txt_mlp.net.0.proj.lora_A.weight": tensor });
    await expect(importAsset(dir, "", "lora", "old.safetensors", chunks(old))).rejects.toThrow("旧版 Qwen-Image");

    const good = safetensors({
      __metadata__: { trigger_word: "Transform the image into a clay sculpture style", base_model: "Qwen/Qwen-Image-2.1" },
      "transformer_blocks.0.img_mlp.out.lora_A.weight": tensor,
    });
    const asset = await importAsset(dir, "", "lora", "clay.safetensors", chunks(good));
    const info = await inspectLora(asset.path!);
    expect(info.errors).toEqual([]);
    expect(info.trigger_words).toEqual(["Transform the image into a clay sculpture style"]);

    await writeLoraNotes(asset.path!, parseLoraMeta({ name: "黏土", description: "黏土质感" }), { source_url: "https://x" });
    await importAsset(dir, "", "lora", "clay-again.safetensors", chunks(good));
    const sidecar = JSON.parse(await readFile(asset.path!.replace(/\.safetensors$/, ".json"), "utf8"));
    expect(sidecar).toMatchObject({ name: "黏土", description: "黏土质感", source_url: "https://x", kind: "lora" });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("downloading a LoRA from the web asks first; other imports do not", async () => {
  const worker = { transportConfig: () => ({ agentConfirm: "advanced" }) } as any;
  const ask = await gateDecision(worker, "qwen_image_import", {
    kind: "lora",
    url: "https://huggingface.co/a/b/resolve/main/x.safetensors",
    notes: { description: "黏土质感" },
  });
  expect(ask.ask).toBe(true);
  expect(ask.text).toContain("黏土质感");
  expect((await gateDecision(worker, "qwen_image_import", { kind: "lora", path: "/x.safetensors" })).ask).toBe(false);
  expect((await gateDecision(worker, "qwen_image_import", { url: "https://img/a.png" })).ask).toBe(false);
  const off = { transportConfig: () => ({ agentConfirm: "off" }) } as any;
  expect((await gateDecision(off, "qwen_image_import", { kind: "lora", url: "https://huggingface.co/a" })).ask).toBe(false);
});
