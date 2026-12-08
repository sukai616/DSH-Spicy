import { useEffect, useState } from "react";
import { request } from "./api.js";
import { STYLE } from "./style.js";

/**
 * Plan card under a qwen_image_plan(action=propose) result: the agent's
 * recommended options, each confirmable by the user. Confirming here is what
 * lets qwen_generate_image(plan_id) run without another approval dialog.
 */
export const PLAN_KIND = "qwen-studio-plan";
interface Event {
  type: string;
  seq: number;
  data: Record<string, any>;
}
interface PlanRef {
  planId: string;
  title: string;
  seq: number;
}
interface PlanView {
  plan_id: string;
  title: string;
  status: "pending" | "confirmed" | "cancelled";
  chosen: number | null;
  confirmed_by: "card" | "panel" | null;
  job_ids: string[];
  options: Array<{
    option: number;
    label: string;
    reason: string;
    summary: string[];
    warnings: string[];
    download: { name: string; url: string; page?: string; why?: string } | null;
  }>;
}
export function parsePlan(event: Event): PlanRef | undefined {
  if (event.type !== "tool/result") return;
  const meta = event.data.meta;
  if (meta?.kind === PLAN_KIND && typeof meta.plan_id === "string" && /^[a-f0-9]{32}$/.test(meta.plan_id))
    return { planId: meta.plan_id, title: String(meta.title ?? ""), seq: event.seq };
}
export const planDefinition = {
  kind: PLAN_KIND,
  target: "chat",
  match(event: Event) {
    return parsePlan(event) ? { id: `plan:${event.seq}`, role: "start" } : null;
  },
  start(_context: unknown, match: { event: Event }) {
    return parsePlan(match.event);
  },
  update(context: { state: PlanRef }) {
    return context.state;
  },
  buildViewNode(context: { state?: PlanRef; key: string; id: string }) {
    if (!context.state) return null;
    return {
      key: context.key,
      kind: PLAN_KIND,
      id: context.id,
      target: "chat",
      anchorSeq: context.state.seq,
      location: { kind: "session" },
      visibility: "visible",
      data: context.state,
    };
  },
};

type InputActions = { setDraft?(text: string): void; submit?(): void };

export function ConversationPlan({
  node,
  inputActions,
}: {
  node: { data: PlanRef };
  inputActions?: InputActions;
}) {
  const { planId, title } = node.data;
  const [plan, setPlan] = useState<PlanView>(),
    [error, setError] = useState(""),
    [notice, setNotice] = useState(""),
    [busy, setBusy] = useState(false);
  const load = () =>
    request<PlanView>("plan?id=" + planId)
      .then((value) => {
        setPlan(value);
        setError("");
      })
      .catch((e) => setError(e instanceof Error ? e.message : String(e)));
  useEffect(() => {
    void load();
    // The panel may confirm the plan while this card is visible.
    const timer = setInterval(() => void load(), 5000);
    return () => clearInterval(timer);
  }, [planId]);
  const act = async (data: Record<string, unknown>, done: string) => {
    setBusy(true);
    setNotice("");
    try {
      const value = await request<PlanView | { plan_id: string }>("plan", { id: planId, ...data });
      if ("options" in value) setPlan(value);
      else await load();
      setNotice(done);
      if (data.action === "confirm") {
        const label = (value as PlanView).options?.find((o) => o.option === data.option)?.label ?? "";
        if (inputActions?.setDraft && inputActions.submit) {
          inputActions.setDraft(`开始，按已确认的方案「${label}」生成（plan_id=${planId}）`);
          inputActions.submit();
          setNotice(`已确认「${label}」，已自动通知 agent 继续。`);
        } else {
          setNotice(`${done}（宿主不支持自动发送，请在对话里回复「开始」）`);
        }
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  const open = plan?.status === "pending";
  return (
    <section className="q2 q2-plan-card" aria-label="生图方案">
      <style>{STYLE}</style>
      <header>
        <strong>{plan?.title || title || "生图方案"}</strong>
        <span className={`q2-plan-status q2-plan-${plan?.status ?? "pending"}`}>
          {plan?.status === "confirmed"
            ? `已确认${plan.confirmed_by === "panel" ? "（面板）" : ""}`
            : plan?.status === "cancelled"
              ? "已取消"
              : "等你选择"}
        </span>
      </header>
      {!plan && !error && <p className="q2-muted">正在读取方案…</p>}
      {plan?.options.map((o) => (
        <article key={o.option} className={plan.chosen === o.option ? "q2-plan-option q2-plan-chosen" : "q2-plan-option"}>
          <h4>{o.label}</h4>
          {o.reason && <p>{o.reason}</p>}
          {o.download && (
            <p className="q2-plan-download">
              需要先从网上下载 LoRA「{o.download.name}」
              {o.download.why ? `：${o.download.why}` : ""}
              {(o.download.page || o.download.url) && (
                <>
                  {" "}
                  <a href={o.download.page || o.download.url} target="_blank" rel="noreferrer">
                    查看模型页
                  </a>
                </>
              )}
            </p>
          )}
          <ul>
            {o.summary.map((line, i) => (
              <li key={i}>{line}</li>
            ))}
          </ul>
          {o.warnings.map((w, i) => (
            <p key={i} className="q2-plan-warning">
              ⚠ {w}
            </p>
          ))}
          {open && (
            <div className="q2-plan-actions">
              <button
                className="q2-primary"
                disabled={busy}
                onClick={() =>
                  void act(
                    { action: "confirm", option: o.option },
                    o.download
                      ? `已确认「${o.label}」。在对话里回复「开始」，agent 会先下载这个 LoRA（会弹下载确认），再按方案生成。`
                      : `已确认「${o.label}」。在对话里回复「开始」或任意内容，agent 就会按这个方案生成。`,
                  )
                }
              >
                用这个方案
              </button>
              {!o.download && <button
                disabled={busy}
                onClick={() =>
                  void act(
                    { action: "to_panel", option: o.option },
                    "已载入图像工坊 → 高级设置。调整后点「确认方案并完成」，再回到对话让 agent 继续。",
                  )
                }
              >
                在面板中调整
              </button>}
            </div>
          )}
        </article>
      ))}
      {open && (
        <footer>
          <button disabled={busy} onClick={() => void act({ action: "cancel" }, "已取消。可以在对话里告诉 agent 你想要的效果。")}>
            都不要
          </button>
        </footer>
      )}
      {notice && <p className="q2-plan-notice">{notice}</p>}
      {error && <p className="q2-error">{error}</p>}
    </section>
  );
}
