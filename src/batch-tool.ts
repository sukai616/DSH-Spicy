import type { Context } from "@deepseek-ai/cordis";
import { defineTool } from "@deepseek-ai/dsh-tools";
import { setTimeout as wait } from "node:timers/promises";
import { readJobs } from "./storage.js";
import { recordInvocation } from "./invocations.js";
import type { Worker } from "./worker.js";
import { generationParameters } from "./generation-parameters.js";
import { generationPayload, newJobId, validateGeneration, type GenerationArgs } from "./generation-request.js";
import { expandCastArgs, loadCastCatalog } from "./cast.js";
import { resolveConfig } from "./resolved-config.js";
import { requireGate } from "./confirm-gate.js";

const output = {
  schema: {
    type: "object",
    properties: { result: { type: "string", required: true } },
    additionalProperties: false,
  },
  render: (_args: unknown, value: { result: string }) => [{ type: "text" as const, text: value.result }],
} as const;

/**
 * 队列总容量 = 一次提交量的上限，单一常量控制。
 *
 * 服务端本身就是一个 worker 线程 + pending 计数排队（backend/server.py 的
 * ThreadPoolExecutor(max_workers=1) 与 MAX_QUEUE），提交立即返回 202、按序执行。
 * 所以客户端不需要再等空位：只要不超过这个总量，一次就能全部提交进队列。
 */
export const MAX_JOBS = 100;

async function visible(dir: string, id: string, deadline: number) {
  while (Date.now() < deadline) {
    if ((await readJobs(dir)).some((job) => job.id === id)) return;
    await wait(200);
  }
}

export function registerBatchTool(ctx: Context, worker: Worker) {
  ctx.tools.register(defineTool({
    name: "qwen_image_batch",
    description: "Submit up to 100 independent Qwen image jobs in one call, then return their real task ids without waiting for pixels. Each job accepts the same parameters as qwen_generate_image. The queue capacity and the per-call limit are the same number (100), so one call can fill the whole queue; the server runs exactly one job at a time (this 24GB machine cannot hold two at once) and executes them in submission order, so do not split a large batch across calls. A failed job is reported per index and never stops the rest. This tool only submits: poll qwen_image_jobs / qwen_image_status for progress, and use qwen_image_gallery for lineage. Never invent ids, never retry accepted jobs automatically.",
    timeoutMs: 600000,
    parameters: {
      jobs: {
        type: "array",
        required: true,
        description: "1–100 independent jobs. Each item requires prompt and accepts the same generation parameters as qwen_generate_image.",
        items: {
          type: "object",
          properties: {
            cast: { type: "string", description: "Optional group name; expands to that group's images by role, prompt sentences, default LoRAs and size. Same semantics as qwen_generate_image cast." },
            pose: { type: "string", description: "Only with cast: pose group name or 32-character control asset id, placed first as <image1>." },
            extra: { type: "string", description: "Only with cast: comma-separated extra group names merged into the main group." },
            roles: { type: "array", items: { type: "string" }, description: "Only with cast: restrict to these roles." },
            tags: { type: "array", items: { type: "string" }, description: "Only with cast: pick only members with any of these tags." },
            per_role: { type: "integer", description: "Only with cast: images per role, default 1." },
            ...generationParameters,
          },
          additionalProperties: false,
        },
      },
    },
    output,
    async execute({ jobs }, exec) {
      if (!Array.isArray(jobs) || !jobs.length || jobs.length > MAX_JOBS)
        throw Error(`jobs 需要 1–${MAX_JOBS} 个独立任务`);
      await requireGate(worker, "qwen_image_batch", { jobs }, String(exec.callId));
      // 不再等待空位：服务端接收即入队（单 worker 串行执行），这里只负责把任务提交完。
      // deadline 只用于确认「任务已被服务端记录」的短暂轮询，与单张耗时无关。
      const dir = worker.directory(), deadline = Date.now() + jobs.length * 60 * 1000;
      // 只有真的用了 cast 才读分组库，普通批量文生图不额外读盘。
      const usesCast = jobs.some((job: any) => job && typeof job.cast === "string" && job.cast.trim());
      const castState = usesCast
        ? await loadCastCatalog(dir, resolveConfig(worker.transportConfig()))
        : null;
      const accepted: Array<{ index: number; id: string; seed?: number }> = [];
      const failed: Array<{ index: number; error: string }> = [];
      for (const [index, raw] of jobs.entries()) {
        exec.signal.throwIfAborted();
        let args = raw as GenerationArgs;
        try {
          if (castState && (raw as any).cast) {
            const expanded = expandCastArgs(raw as Record<string, any>, castState.book, castState.catalog);
            args = expanded.args as unknown as GenerationArgs;
          }
          if (!args.prompt?.trim()) throw Error("prompt 不能为空");
          validateGeneration(args);
          // 队列满由服务端以 202 前的校验拒绝（pending >= MAX_QUEUE），这里不预判，
          // 避免本地与运行时状态不一致时误拒。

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
