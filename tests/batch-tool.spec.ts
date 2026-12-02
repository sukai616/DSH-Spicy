import { test, expect, vi } from "vitest";
vi.mock("@deepseek-ai/dsh-tools", () => ({ defineTool: (options: unknown) => options }));
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { MAX_JOBS, registerBatchTool } from "../src/batch-tool.js";

async function setup() {
  const dir = await mkdtemp(join(tmpdir(), "qwen-batch-"));
  const tools = new Map<string, any>();
  const worker = {
    directory: () => dir,
    post: vi.fn(async (path: string, payload: any) => {
      if (payload.prompt.includes("fail")) throw Error("backend rejected");
      await mkdir(join(dir, "images", payload.id), { recursive: true });
      // 强制串行后 slot() 等的是「队列里一个未完成任务都不剩」；测试里没有真实执行器，
      // 所以这里直接写成终态，否则下一个任务会一直等这个永远不结束的 queued 任务。
      await writeFile(join(dir, "images", payload.id, "job.json"), JSON.stringify({
        id: payload.id, prompt: payload.prompt, status: "complete", seed: payload.seed,
        width: payload.width, height: payload.height, steps: payload.steps, started_at: Date.now() / 1000,
      }));
      return { ok: true };
    }),
  };
  registerBatchTool({ tools: { register: (t: any) => tools.set(t.name, t) } } as any, worker as any);
  const run = async (args: object) => JSON.parse((await tools.get("qwen_image_batch").execute(args, {
    callId: "call-1", agent: { id: "agent" }, signal: new AbortController().signal,
  })).result);
  return { dir, worker, run };
}

test("batch submits independent jobs, returns real ids and reports per-job failures", async () => {
  const f = await setup();
  try {
    const result = await f.run({ jobs: [
      { prompt: "first", seed: 1 },
      { prompt: "fail this", seed: 2 },
      { prompt: "third", seed: 3 },
    ] });
    expect(result.submitted).toBe(2);
    expect(result.accepted.map((a: any) => a.seed)).toEqual([1, 3]);
    expect(result.accepted[0].id).toMatch(/^[a-f0-9]{32}$/);
    expect(result.failed).toEqual([{ index: 1, error: "backend rejected" }]);
    expect(f.worker.post).toHaveBeenCalledTimes(3);
  } finally { await rm(f.dir, { recursive: true, force: true }); }
});

test("batch rejects invalid job counts and impossible parallelism", async () => {
  const f = await setup();
  try {
    await expect(f.run({ jobs: [] })).rejects.toThrow("1–100");
    // 本机强制串行，max_parallel 已不再接受；传了也不会放开并发。
    const serial = await f.run({ jobs: [{ prompt: "ok", seed: 7 }, { prompt: "ok2", seed: 8 }] });
    expect(serial.submitted).toBe(2);
    const invalid = await f.run({ jobs: [{ prompt: "ok", reference_mode: "edit" }] });
    expect(invalid.submitted).toBe(0);
    expect(invalid.failed[0].error).toContain("source_image_id");
  } finally { await rm(f.dir, { recursive: true, force: true }); }
});

test("one call fills the whole queue: 100 jobs submit without waiting for slots", async () => {
  const f = await setup();
  try {
    const jobs = Array.from({ length: 100 }, (_, i) => ({ prompt: `job ${i}`, seed: i }));
    const result = await f.run({ jobs });
    // 客户端不再等空位；服务端单 worker 负责串行执行，所以这里应当全部入队。
    expect(result.submitted).toBe(100);
    expect(result.failed).toEqual([]);
    expect(f.worker.post).toHaveBeenCalledTimes(100);
    // 超过总量上限才拒绝。
    await expect(f.run({ jobs: Array.from({ length: 101 }, () => ({ prompt: "over" })) }))
      .rejects.toThrow("1–100");
  } finally { await rm(f.dir, { recursive: true, force: true }); }
}, 120000);

test("the per-call limit and the server queue capacity are the same number", async () => {
  // 两个值分处 TS 与 Python，必须保持一致：一次调用能提交多少，就应等于队列能装多少。
  const { readFile } = await import("node:fs/promises");
  const source = await readFile(new URL("../backend/server.py", import.meta.url), "utf8");
  const match = /^MAX_QUEUE\s*=\s*(\d+)$/m.exec(source);
  expect(match, "backend/server.py 缺少 MAX_QUEUE").not.toBeNull();
  expect(Number(match![1])).toBe(MAX_JOBS);
  expect(MAX_JOBS).toBe(100);
});
