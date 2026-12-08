import type { Context } from "@deepseek-ai/cordis";
import type {} from "@deepseek-ai/dsh-tools";
import type { Worker } from "./worker.js";
import type { Config } from "./config.js";
import { advancedSettings, checkGeneration } from "./plan-check.js";
import { getPlan, planArguments, planConfirmed } from "./plans.js";

/**
 * 生图前确认（agentConfirm）:
 * - off: generate directly (previous behaviour);
 * - advanced (default): ask when a call explicitly uses LoRA, structure control,
 *   inpainting or non-default sampling (a cast group's own LoRAs do not count) — unless it runs a plan the user already
 *   confirmed on the plan card or in the panel;
 * - always: ask for every agent generation.
 *
 * The question goes through DSH's own approval dialog (`tools/pre-execute`
 * → `ask`), so the agent cannot answer it. Panel submissions are not agent
 * tool calls and are never gated.
 */
export type ConfirmMode = "off" | "advanced" | "always";
export const GATED_TOOLS = new Set(["qwen_generate_image", "qwen_image_batch", "qwen_image_import"]);
/** Plugin settings; tolerates minimal worker doubles that only route jobs. */
const settings = (worker: Worker): Config =>
  typeof worker.transportConfig === "function" ? worker.transportConfig() : {};
export function confirmMode(config: Config): ConfirmMode {
  const mode = config.agentConfirm;
  return mode === "off" || mode === "always" ? mode : "advanced";
}

/** Calls that passed through this gate; the tool body refuses calls the gate never saw. */
const seen = new Map<string, number>();
function remember(callId: string) {
  const now = Date.now();
  seen.set(callId, now);
  if (seen.size > 500) for (const [id, at] of seen) if (now - at > 3600_000) seen.delete(id);
}

export interface GateDecision {
  ask: boolean;
  text: string;
}
/** Decide whether a call needs the user's approval and what to show. */
export async function gateDecision(worker: Worker, tool: string, args: Record<string, any>): Promise<GateDecision> {
  const mode = confirmMode(settings(worker));
  if (mode === "off") return { ask: false, text: "" };
  if (tool === "qwen_image_import") {
    // 只有「从网络下载 LoRA」要确认：文件大、来自第三方站点。图片与本机文件照常直接导入。
    if (args.kind !== "lora" || typeof args.url !== "string") return { ask: false, text: "" };
    const notes = (args.notes ?? {}) as Record<string, unknown>;
    return {
      ask: true,
      text: [
        "图像工坊：从网络下载 LoRA 到本机资源库？",
        `地址：${args.url}`,
        ...(typeof args.source_page === "string" ? [`模型页：${args.source_page}`] : []),
        ...(typeof notes.description === "string" ? [`用途：${notes.description}`] : []),
        "文件最大 2GB，可能需要几分钟；只接受 Qwen-Image-2.1 的 .safetensors LoRA。",
      ].join("\n"),
    };
  }
  if (tool === "qwen_image_batch") {
    const jobs: Record<string, any>[] = Array.isArray(args.jobs) ? args.jobs : [];
    const advanced = [...new Set(jobs.flatMap((job) => advancedSettings(job ?? {})))];
    if (mode === "advanced" && !advanced.length) return { ask: false, text: "" };
    const first = jobs[0] ? await checkGeneration(worker, jobs[0]) : undefined;
    return {
      ask: true,
      text: [
        `图像工坊：批量提交 ${jobs.length} 个任务${advanced.length ? `，使用 ${advanced.join("、")}` : ""}`,
        ...(first ? ["第 1 个任务：", ...first.summary, ...first.warnings.map((w) => "⚠ " + w)] : []),
      ].join("\n"),
    };
  }
  if (args.plan_id !== undefined) {
    const plan = await getPlan(worker.directory(), args.plan_id);
    if (!plan) return { ask: false, text: "" }; // the tool body reports the missing plan
    if (planConfirmed(plan, args.option)) return { ask: false, text: "" };
    let index: number;
    try {
      index = planArguments(plan, args).index;
    } catch {
      return { ask: false, text: "" }; // invalid call; the tool body explains it
    }
    const option = plan.options[index]!;
    return {
      ask: true,
      text: [`图像工坊：按「${plan.title} · ${option.label}」生图？`, ...option.summary, ...option.warnings.map((w) => "⚠ " + w)].join("\n"),
    };
  }
  const advanced = advancedSettings(args);
  if (mode === "advanced" && !advanced.length) return { ask: false, text: "" };
  const check = await checkGeneration(worker, args);
  if (check.errors.length) return { ask: false, text: "" }; // let the tool fail with its own message, no dialog
  return {
    ask: true,
    text: [
      `图像工坊：确认生图设置${advanced.length ? `（${advanced.join("、")}）` : ""}`,
      ...check.summary,
      ...check.warnings.map((w) => "⚠ " + w),
    ].join("\n"),
  };
}

/**
 * For the tool body: refuse a call that needs confirmation but never went
 * through the gate (e.g. a host that skips plugin pre-execute listeners).
 * Calls that would not need confirmation run as before.
 */
export async function requireGate(worker: Worker, tool: string, args: Record<string, any>, callId: string) {
  if (seen.delete(String(callId))) return;
  if (!(await gateDecision(worker, tool, args)).ask) return;
  throw Error(
    "这次生图需要你先确认，但宿主没有经过插件的确认步骤，为安全起见未提交。请新开会话再试；若仍失败，可在插件设置把「生图前确认」改为关闭。",
  );
}

/** The session's effective approval policy, or undefined when the host does not expose it. */
function approvalPolicy(ctx: Context, exec: { agent?: { session?: unknown } }): string | undefined {
  try {
    const approval = (ctx as any).get?.("approval") as { effectivePolicy?(session: unknown): string } | undefined;
    const session = exec.agent?.session;
    return session === undefined ? undefined : approval?.effectivePolicy?.(session);
  } catch {
    return undefined;
  }
}

export function registerConfirmGate(ctx: Context, worker: Worker) {
  ctx.on("tools/pre-execute", async (exec, next) => {
    if (!GATED_TOOLS.has(exec.name)) return next();
    const downstream = await next();
    if (downstream.kind !== "allow") return downstream;
    let decision: GateDecision;
    try {
      decision = await gateDecision(worker, exec.name, (exec.arguments ?? {}) as Record<string, any>);
    } catch (error) {
      // Never let a broken check silently allow an advanced generation.
      decision = { ask: true, text: `图像工坊：无法整理生图设置（${error instanceof Error ? error.message : String(error)}），是否仍要生成？` };
    }
    remember(String(exec.callId));
    if (!decision.ask) return downstream;
    // 会话审批策略为 never（如 danger-full-access 预设）时，宿主不弹框、直接把 ask 判成 rejected。
    // 用户已选择完全放行，这里就不再请求确认。
    if (approvalPolicy(ctx, exec) === "never") return downstream;
    return {
      kind: "ask" as const,
      // 宿主没有审批通道时，这句话会原样作为拒绝原因返回给 agent，所以要写成可执行的下一步。
      reason:
        "qwen-image-confirm: 这次生图需要用户确认。如果没有出现确认框，改用 qwen_image_plan(action=\"propose\") 让用户在方案卡片里确认，再用 qwen_generate_image(plan_id) 生成",
      displayReason: { en: "Image Studio: confirm generation settings\n" + decision.text, zh: decision.text },
    };
  });
}
