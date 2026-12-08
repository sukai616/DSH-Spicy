import { readFile, mkdir, realpath } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { atomicJSON } from "./storage.js";

/**
 * Generation plans: the agent's recommended settings (1–3 options) waiting for
 * the user's choice. A plan is confirmed only from the user's side — the plan
 * card in the conversation or the advanced-settings panel — never by the agent.
 * The confirmation gate lets a `qwen_generate_image(plan_id=…)` call through
 * without another prompt once the chosen option is confirmed.
 */
export type PlanStatus = "pending" | "confirmed" | "cancelled";
export interface PlanDownload {
  name: string;
  url: string;
  page?: string;
  why?: string;
}
export interface PlanOption {
  label: string;
  reason: string;
  /** A LoRA found on the web that this option needs; it is not in args until imported. */
  download?: PlanDownload;
  /** Exact qwen_generate_image arguments (prompt included, cast not expanded). */
  args: Record<string, unknown>;
  summary: string[];
  warnings: string[];
}
export interface Plan {
  id: string;
  title: string;
  status: PlanStatus;
  created_at: number;
  updated_at: number;
  options: PlanOption[];
  chosen?: number;
  confirmed_by?: "card" | "panel";
  confirmed_at?: number;
  job_ids: string[];
}
interface PlanStore {
  schemaVersion: 1;
  items: Plan[];
}
export const MAX_PLAN_OPTIONS = 3;
const MAX_PLANS = 50;
/** A confirmed plan may be reused (rerun, small batch) for one day. */
export const PLAN_TTL_MS = 24 * 60 * 60 * 1000;
export const validPlanId = (id: unknown): id is string =>
  typeof id === "string" && /^[a-f0-9]{32}$/.test(id);

const file = (dir: string) => join(dir, "state", "plans.json");
export async function readPlans(dir: string): Promise<PlanStore> {
  try {
    const data = JSON.parse(await readFile(file(dir), "utf8"));
    if (data?.schemaVersion !== 1 || !Array.isArray(data.items)) throw Error("方案文件格式无效");
    return { schemaVersion: 1, items: data.items as Plan[] };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { schemaVersion: 1, items: [] };
    throw error;
  }
}
export async function getPlan(dir: string, id: unknown) {
  if (!validPlanId(id)) return undefined;
  return (await readPlans(dir)).items.find((p) => p.id === id);
}

const locks = new Map<string, Promise<unknown>>();
export function mutatePlans<T>(dir: string, change: (store: PlanStore) => T | Promise<T>): Promise<T> {
  const previous = locks.get(dir) ?? Promise.resolve();
  const next = previous
    .catch(() => {})
    .then(async () => {
      const store = await readPlans(dir);
      const result = await change(store);
      store.items = store.items.slice(-MAX_PLANS);
      const state = join(dir, "state");
      await mkdir(state, { recursive: true });
      if ((await realpath(state)) !== join(await realpath(dir), "state"))
        throw Error("方案目录不可使用符号链接");
      await atomicJSON(file(dir), store);
      return result;
    });
  locks.set(dir, next);
  void next
    .finally(() => {
      if (locks.get(dir) === next) locks.delete(dir);
    })
    .catch(() => {});
  return next;
}

export function createPlan(dir: string, title: string, options: PlanOption[]) {
  if (!options.length || options.length > MAX_PLAN_OPTIONS) throw Error(`方案需要 1–${MAX_PLAN_OPTIONS} 个选项`);
  const now = Date.now();
  const plan: Plan = {
    id: randomUUID().replaceAll("-", ""),
    title: title.trim().slice(0, 80) || "生图方案",
    status: "pending",
    created_at: now,
    updated_at: now,
    options,
    job_ids: [],
  };
  return mutatePlans(dir, (store) => {
    store.items.push(plan);
    return plan;
  });
}

function requirePlan(store: PlanStore, id: unknown) {
  const plan = validPlanId(id) ? store.items.find((p) => p.id === id) : undefined;
  if (!plan) throw Error("方案不存在或已过期；请让 agent 重新提出方案");
  return plan;
}
function optionIndex(plan: Plan, option: unknown) {
  const index = option === undefined || option === null ? (plan.options.length === 1 ? 0 : NaN) : Number(option);
  if (!Number.isInteger(index) || index < 0 || index >= plan.options.length)
    throw Error(plan.options.length > 1 ? `请指定选项 0–${plan.options.length - 1}` : "方案选项无效");
  return index;
}

/** User-side confirmation (plan card or panel). `args` replaces the option when the panel adjusted it. */
export function confirmPlan(
  dir: string,
  id: unknown,
  option: unknown,
  by: "card" | "panel",
  adjusted?: { args: Record<string, unknown>; summary: string[]; warnings: string[] },
) {
  return mutatePlans(dir, (store) => {
    const plan = requirePlan(store, id);
    if (plan.status === "cancelled") throw Error("方案已取消；请让 agent 重新提出方案");
    const index = optionIndex(plan, option);
    if (adjusted) {
      const current = plan.options[index]!;
      plan.options[index] = { ...current, ...adjusted, label: current.label + (by === "panel" ? "（面板调整后）" : "") };
    }
    plan.status = "confirmed";
    plan.chosen = index;
    plan.confirmed_by = by;
    plan.confirmed_at = Date.now();
    plan.updated_at = Date.now();
    return plan;
  });
}

export function cancelPlan(dir: string, id: unknown) {
  return mutatePlans(dir, (store) => {
    const plan = requirePlan(store, id);
    plan.status = "cancelled";
    plan.updated_at = Date.now();
    return plan;
  });
}

export function recordPlanJob(dir: string, id: string, jobId: string) {
  return mutatePlans(dir, (store) => {
    const plan = store.items.find((p) => p.id === id);
    if (plan) {
      plan.job_ids = [...plan.job_ids, jobId].slice(-20);
      plan.updated_at = Date.now();
    }
  });
}

/**
 * Arguments for `qwen_generate_image(plan_id, option)`. Only these two keys may
 * be passed with a plan: anything else would bypass what the user confirmed.
 */
export function planArguments(plan: Plan, raw: Record<string, unknown>) {
  const extra = Object.keys(raw).filter((k) => k !== "plan_id" && k !== "option" && raw[k] !== undefined);
  if (extra.length)
    throw Error(`使用 plan_id 时不要再传其他参数（${extra.join("、")}）；要改设置就重新提出方案`);
  if (plan.status === "cancelled") throw Error("方案已取消；请重新提出方案");
  const index =
    raw.option === undefined && plan.chosen !== undefined ? plan.chosen : optionIndex(plan, raw.option);
  const download = plan.options[index]!.download;
  if (download)
    throw Error(
      `这套方案要先下载 LoRA「${download.name}」：先 qwen_image_import(kind="lora", url="${download.url}", notes=…)，` +
        "再把返回的 path 和推荐权重加进这套方案的设置，直接调用 qwen_generate_image（宿主会弹一次确认）。",
    );
  return { index, args: { ...plan.options[index]!.args } };
}

/** Whether the confirmed choice covers this call without asking again. */
export function planConfirmed(plan: Plan, option: unknown, now = Date.now()) {
  if (plan.status !== "confirmed" || plan.chosen === undefined || !plan.confirmed_at) return false;
  if (now - plan.confirmed_at > PLAN_TTL_MS) return false;
  return option === undefined || option === null || Number(option) === plan.chosen;
}
