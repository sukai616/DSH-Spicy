import type { Context } from "@deepseek-ai/cordis";
import { defineTool } from "@deepseek-ai/dsh-tools";
import { setTimeout as wait } from "node:timers/promises";
import { active } from "./shared.js";
import { readJobs } from "./storage.js";
import { recordInvocation } from "./invocations.js";
import type { Worker } from "./worker.js";
import { generationParameters } from "./generation-parameters.js";
import { generationPayload, newJobId, validateGeneration, type GenerationArgs } from "./generation-request.js";

const output = {
  schema: {
    type: "object",
    properties: { result: { type: "string", required: true } },
    additionalProperties: false,
  },
  render: (_args: unknown, value: { result: string }) => [{ type: "text" as const, text: value.result }],
} as const;

/** 本机 24GB 统一内存装不下两个任务：并发会互抢内存卡在早期步数，所以强制串行。 */
const MAX_PARALLEL = 1;
/** 排队总容量（含正在跑的那一个）。超出直接拒绝，避免无限堆积把队列拖垮。 */
const QUEUE_CAPACITY = 100;

async function slot(dir: string, deadline: number) {
  for (;;) {
    const running = (await readJobs(dir)).filter(active).length;
    if (running < MAX_PARALLEL) return;
    if (Date.now() > deadline) throw Error("等待队列空位超时；已提交的任务保留，请用 qwen_image_jobs 查看");
    await wait(500);
  }
}

/** 队列已满立即拒绝：等到 deadline 才报错会让调用方白等几分钟，不如马上说清楚。 */
async function reserve(dir: string) {
  const pending = (await readJobs(dir)).filter(active).length;
  if (pending >= QUEUE_CAPACITY)
    throw Error(`队列已满（上限 ${QUEUE_CAPACITY} 个），请先用 qwen_image_jobs 查看或等待已有任务完成`);
}

async function visible(dir: string, id: string, deadline: number) {
  while (Date.now() < deadline) {
    if ((await readJobs(dir)).some((job) => job.id === id)) return;
    await wait(200);
  }
}

export function registerBatchTool(ctx: Context, worker: Worker) {
  ctx.tools.register(defineTool({
    name: "qwen_image_batch",
    description: "Submit 1–10 independent Qwen image jobs in one call, then return their real task ids without waiting for pixels. Each job accepts the same parameters as qwen_generate_image. Submission is strictly serial (this 24GB machine cannot hold two jobs at once, so parallel jobs would stall on memory) and the queue holds at most 100 unfinished jobs; a failed job is reported per index and never stops the rest. This tool only submits: poll qwen_image_jobs / qwen_image_status for progress, and use qwen_image_gallery for lineage. Never invent ids, never retry accepted jobs automatically.",
    timeoutMs: 900000,
    parameters: {
      jobs: {
        type: "array",
        required: true,
        description: "1–10 independent jobs. Each item requires prompt and accepts the same generation parameters as qwen_generate_image.",
        items: {
          type: "object",
          properties: generationParameters,
          additionalProperties: false,
        },
      },
    },
    output,
    async execute({ jobs }, exec) {
      if (!Array.isArray(jobs) || !jobs.length || jobs.length > 10) throw Error("jobs 需要 1–10 个独立任务");
      // 强制串行后 slot() 等的是「队列里一个任务都不剩」，所以等待时长直接受单张耗时支配：
      // 官方档单张可达 35–40 分钟，前面还压着别的任务时更久。deadline 只兜住「一直排不上」，
      // 按任务数与单张上限放大，不去猜精确值。
      const dir = worker.directory(), deadline = Date.now() + (jobs.length + QUEUE_CAPACITY) * 10 * 60 * 1000;
      const accepted: Array<{ index: number; id: string; seed?: number }> = [];
      const failed: Array<{ index: number; error: string }> = [];
      for (const [index, raw] of jobs.entries()) {
        exec.signal.throwIfAborted();
        const args = raw as GenerationArgs;
        try {
          if (!args.prompt?.trim()) throw Error("prompt 不能为空");
          validateGeneration(args);
          await reserve(dir);
          await slot(dir, deadline);
          const id = newJobId();
          await recordInvocation(dir, `${exec.callId}:${index}`, args.prompt, id, undefined, exec.agent?.id ?? "");
          try {
            await worker.post("/v1/jobs", generationPayload(args, id), true);
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            await recordInvocation(dir, `${exec.callId}:${index}`, args.prompt, id, message, exec.agent?.id ?? "");
            throw error;
          }
          await visible(dir, id, Math.min(deadline, Date.now() + 5000));
          accepted.push({ index, id, ...(args.seed !== undefined ? { seed: args.seed } : {}) });
        } catch (error) {
          if (exec.signal.aborted) throw error;
          failed.push({ index, error: error instanceof Error ? error.message : String(error) });
        }
      }
      return {
        result: JSON.stringify({
          accepted, failed,
          submitted: accepted.length,
          note: "任务已异步提交，图片尚未生成；用 qwen_image_jobs 或 qwen_image_status 查进度。失败项未重试，确认原因后再提交。",
        }),
      };
    },
  }));
}
