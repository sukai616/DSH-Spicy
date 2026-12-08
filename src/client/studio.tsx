import { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowUp,
  ArrowLeft,
  Image,
  Star,
  Download,
  X,
  RotateCcw,
  Archive,
  Trash2,
  SlidersHorizontal,
  Check,
  Plus,
  Search,
  LoaderCircle,
  ChevronDown,
} from "lucide-react";
import { active, statusLabel, type Job, type Snapshot } from "../shared.js";
import { request, imageURL, download, lastSnapshot, cache, pollSnapshot, APIError } from "./api.js";
import { CreationPreview } from "./creation-preview.js";
import { defaultDraft } from "./preset-bar.js";
import { AdvancedSettings } from "./advanced-settings.js";
import { ResourceManager } from "./resource-manager.js";
import { ParameterHelp, STEPS_HELP, SEED_HELP } from "./parameter-help.js";
import {
  usePrivacyGallery,
  defaultGallery,
  galleryMatches,
} from "./gallery-preferences.js";
import { previewCandidate } from "./preview-follow.js";
import { groupByDay } from "./gallery-timeline.js";
import { STYLE } from "./style.js";
const DRAFT = "qwen-studio-draft-v1",
  RECEIPT = "qwen-studio-submission-v1";
type Draft = import("./creation-draft.js").CreationDraft;
import {
  ASPECT_RATIOS,
  SIZE_TIERS,
  draftDefaults as defaults,
  generationPayload,
  normalizeSize,
  ratioForSize,
  reuseDraft,
} from "./creation-draft.js";
/** Turbo 蒸馏权重的设计采样点；本机只有 Turbo，步数不可调。 */
const TURBO_STEPS = 8;
/** 图库筛选项：option 和「当前值」标签共用同一份定义，避免两处文案走样。 */
const GALLERY_FILTERS: ReadonlyArray<{
  value: string;
  label: string;
  privateOnly?: boolean;
  publicOnly?: boolean;
}> = [
  { value: "all", label: "全部作品", publicOnly: true },
  { value: "favorites", label: "收藏" },
  { value: "private", label: "隐私图库", privateOnly: true },
  { value: "archived", label: "已归档" },
  { value: "trash", label: "回收站" },
];
function readDraft(): Draft {
  try {
    const merged = { ...defaults, ...JSON.parse(localStorage.getItem(DRAFT) ?? "{}") };
    // 旧草稿存的是 base 模型的 30/40 步，放着只会让画面变脏。
    if (merged.steps !== TURBO_STEPS) merged.steps = TURBO_STEPS;
    // 本机 Turbo 是 cfg1 权重：非 1 的 guidance 与任何负向词都会被服务端直接拒绝
    // （runs without CFG）。旧草稿里残留的 base 参数在这里归正，免得提交后才报错。
    if (merged.guidance !== 1) merged.guidance = 1;
    if (merged.negativePrompt) merged.negativePrompt = "";
    // 旧草稿可能存着不在任何比例阶梯里的历史尺寸，归一到当前比例的合法档位。
    merged.size = normalizeSize(ratioForSize(merged.size), merged.size);
    // 旧草稿没有 textEncoder，或存着界面已不提供的 auto；默认必须是 full
    // （中文提示词、画面文字、定稿都要它），只有显式 small 才保持。
    if (merged.textEncoder !== "full" && merged.textEncoder !== "small")
      merged.textEncoder = "full";
    return merged;
  } catch {
    return defaults;
  }
}
/**
 * 面板草稿镜像到插件后端（state/panel-draft.json）：Agent 用它读「面板当前设置」，
 * 也通过它把方案送回面板。浏览器里的 localStorage 仍是面板自己的副本。
 */
let draftTimer: ReturnType<typeof setTimeout> | undefined;
function pushDraft(value: Draft, immediately = false) {
  if (draftTimer) clearTimeout(draftTimer);
  const send = () => {
    const { missingResources: _, ...draft } = value;
    void request("panel-draft", { draft }).catch(() => {});
  };
  if (immediately) send();
  else draftTimer = setTimeout(send, 800);
}
interface PanelDraftState {
  revision: number;
  from?: "panel" | "agent";
  draft: Draft | null;
  pending_plan?: { id: string; option: number; label: string };
}
let submitting: Promise<unknown> | undefined;
function dispatch(payload: unknown) {
  if (!submitting)
    submitting = request("jobs", payload)
      .then((v) => {
        localStorage.removeItem(RECEIPT);
        return v;
      })
      .finally(() => {
        submitting = undefined;
      });
  return submitting;
}
export function Studio() {
  const privacy = usePrivacyGallery();
  const [advancedOpen, setAdvancedOpen] = useState(false);
  /** 可用于出图的分组（资源库 → 分组）。 */
  const [castGroups, setCastGroups] = useState<Array<{ id: string; label: string; count: number }>>([]);
  const closeAdvanced = useCallback(() => setAdvancedOpen(false), []);
  const [resourcesOpen, setResourcesOpen] = useState(false);
  const closeResources = useCallback(() => setResourcesOpen(false), []);
  const [draft, setDraft] = useState<Draft>(readDraft),
    [snapshot, setSnapshot] = useState<Snapshot | undefined>(lastSnapshot),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(Boolean(submitting)),
    [view, setViewState] = useState(
      () => localStorage.getItem("qwen-studio-view") || "create",
    );
  const enabledLoraCount = draft.loras.filter(
    (l) => l.enabled !== false,
  ).length;
  const setView = (value: string) => {
    if (value === "gallery") {
      setFilter(defaultGallery(privacy));
      setSelection(new Set());
    }
    localStorage.setItem("qwen-studio-view", value);
    setViewState(value);
  };
  const [selectedId, setSelectedId] = useState(
    () => localStorage.getItem("qwen-studio-selected") || "",
  );
  const [historyIds, setHistoryIds] = useState<string[]>(() => {
    try {
      return JSON.parse(localStorage.getItem("qwen-studio-history") || "[]");
    } catch {
      return [];
    }
  });
  const chooseResult = (id: string) => {
    setSelectedId(id);
    localStorage.setItem("qwen-studio-selected", id);
  };
  const remember = (id: string) => {
    chooseResult(id);
    setHistoryIds((old) => {
      const next = [id, ...old.filter((v) => v !== id)].slice(0, 16);
      localStorage.setItem("qwen-studio-history", JSON.stringify(next));
      return next;
    });
  };
  const [query, setQuery] = useState(""),
    [filter, setFilter] = useState(() => defaultGallery(privacy)),
    [selection, setSelection] = useState<Set<string>>(new Set()),
    [selecting, setSelecting] = useState(false),
    [detailId, setDetailId] = useState<string | null>(null),
    [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [confirm, setConfirm] = useState<{
      action: string;
      ids: string[];
    } | null>(null),
    [retry, setRetry] = useState(Boolean(localStorage.getItem(RECEIPT))),
    [notice, setNotice] = useState(""),
    [connectionError, setConnectionError] = useState("");
  useEffect(() => {
    setFilter(defaultGallery(privacy));
    setSelection(new Set());
    setDetailId(null);
  }, [privacy]);
  const dismissed = useRef<Set<string>>(
    new Set(
      (() => {
        try {
          return JSON.parse(
            localStorage.getItem("qwen-studio-dismissed") || "[]",
          ) as string[];
        } catch {
          return [];
        }
      })(),
    ),
  );
  const seenActive = useRef(new Set<string>());
  const previewCursor = useRef(
    Number(localStorage.getItem("qwen-studio-preview-cursor")) ||
      Date.now() / 1000,
  );
  useEffect(() => {
    const jobs = snapshot?.jobs ?? [];
    const candidate = previewCandidate(
      jobs,
      selectedId,
      dismissed.current,
      seenActive.current,
      previewCursor.current,
    );
    for (const job of jobs) seenActive.current.add(job.id);
    if (snapshot) {
      previewCursor.current = jobs.reduce(
        (cursor, job) =>
          Number.isFinite(job.started_at)
            ? Math.max(cursor, job.started_at)
            : cursor,
        previewCursor.current,
      );
      localStorage.setItem(
        "qwen-studio-preview-cursor",
        String(previewCursor.current),
      );
    }
    if (candidate) remember(candidate.id);
  }, [snapshot]);
  const clearPreview = () => {
    for (const job of snapshot?.jobs ?? []) dismissed.current.add(job.id);
    localStorage.setItem(
      "qwen-studio-dismissed",
      JSON.stringify([...dismissed.current].slice(-128)),
    );
    chooseResult("");
    setHistoryIds([]);
    localStorage.removeItem("qwen-studio-history");
    update({
      sourceId: "",
      sourceName: "",
      additionalSourceIds: [],
      additionalSourceNames: [],
      maskId: "",
      maskName: "",
      maskEnabled: false,
      maskSourceId: "",
      maskSourceName: "",
    });
    setNotice("已清除预览，图库原图和后台任务均保留");
  };
  const closeRef = useRef<HTMLButtonElement>(null);
  const update = (patch: Partial<Draft>) =>
    setDraft((old) => {
      const missingResources = { ...old.missingResources };
      for (const key of ["sourceId", "controlId", "maskId", "maskSourceId"])
        if (Object.prototype.hasOwnProperty.call(patch, key))
          delete missingResources[key];
      if (Object.prototype.hasOwnProperty.call(patch, "additionalSourceIds"))
        delete missingResources.sourceExtra;
      const value = { ...old, missingResources, ...patch };
      localStorage.setItem(DRAFT, JSON.stringify(value));
      pushDraft(value);
      return value;
    });
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const [pendingPlan, setPendingPlan] = useState<NonNullable<PanelDraftState["pending_plan"]> | null>(null);
  useEffect(() => {
    let alive = true,
      first = true;
    const pull = () =>
      request<PanelDraftState>("panel-draft")
        .then((state) => {
          if (!alive) return;
          setPendingPlan(state.pending_plan ?? null);
          if (state.from === "agent" && state.draft) {
            // Agent 把方案送到面板：载入一次，随后以面板身份回写，避免重复载入。
            const next: Draft = { ...defaults, ...state.draft, missingResources: {} };
            localStorage.setItem(DRAFT, JSON.stringify(next));
            setDraft(next);
            pushDraft(next, true);
            setNotice(`已载入 agent 的方案「${state.pending_plan?.label ?? ""}」，在高级设置里调整后确认`);
            setAdvancedOpen(true);
          } else if (first) pushDraft(draftRef.current, true);
          first = false;
        })
        .catch(() => {});
    void pull();
    const timer = setInterval(pull, 4000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, []);
  const confirmPendingPlan = async () => {
    if (!pendingPlan) return;
    const { missingResources: _, ...value } = draftRef.current;
    await request("plan", {
      action: "confirm",
      from: "panel",
      id: pendingPlan.id,
      option: pendingPlan.option,
      draft: value,
    });
    setPendingPlan(null);
    setNotice(`已确认方案「${pendingPlan.label}」，回到对话让 agent 按它生成`);
  };
  const dismissPendingPlan = () => {
    const { missingResources: _, ...value } = draftRef.current;
    setPendingPlan(null);
    void request("panel-draft", { draft: value, clear_pending: true }).catch(() => {});
  };
  useEffect(() => {
    let alive = true;
    request<{ groups: Array<{ id: string; label: string; members: unknown[] }> }>("cast")
      .then((value) => {
        if (alive)
          setCastGroups(
            value.groups.map((g) => ({ id: g.id, label: g.label, count: g.members.length })),
          );
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);
  useEffect(() => {
    if (localStorage.getItem(DRAFT)) return;
    let alive = true;
    void defaultDraft()
      .then(({ prompt: _, ...values }) => {
        if (alive && !localStorage.getItem(DRAFT)) update(values);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);
  useEffect(() => {
    let alive = true,
      pending = false;
    const poll = async () => {
      if (pending) return;
      pending = true;
      try {
        const s = await pollSnapshot(lastSnapshot);
        cache(s);
        if (alive) {
          setSnapshot(s);
          setRetry(Boolean(localStorage.getItem(RECEIPT)));
          setConnectionError("");
        }
      } catch (e) {
        if (alive) setConnectionError(e instanceof APIError ? e.message : "连接中断，后台任务仍保留。正在重试…");
      } finally {
        pending = false;
      }
    };
    void poll();
    const timer = setInterval(() => void poll(), 1500);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, []);
  useEffect(() => {
    if (!detailId && !confirm) return;
    closeRef.current?.focus();
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setConfirm(null);
        setDetailId(null);
      }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [detailId, confirm]);
  async function refresh() {
    const s = await pollSnapshot(lastSnapshot);
    cache(s);
    setSnapshot(s);
  }
  async function submit(reuseReceipt = false) {
    setError("");
    setBusy(true);
    try {
      const saved = reuseReceipt ? localStorage.getItem(RECEIPT) : null;
      const payload = saved
        ? JSON.parse(saved)
        : generationPayload(
            snapshot?.mode === "local" ? {...draft, imageMode: "default"} : draft,
            snapshot?.mode === "remote" && !snapshot?.remoteAdvanced,
            crypto.randomUUID().replaceAll("-", ""),
          );
      if (
        (enabledLoraCount || draft.controlEnabled || draft.maskEnabled) &&
        (snapshot?.apiVersion ?? 0) < 5
      )
        throw Error("请先重新打开 DSH，加载高级创作服务");
      localStorage.setItem(RECEIPT, JSON.stringify(payload));
      setRetry(true);
      remember(payload.id);
      await dispatch(payload);
      setRetry(false);
      await refresh();
      setNotice("");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
      setRetry(Boolean(localStorage.getItem(RECEIPT)));
    }
  }
  async function action(name: string, ids: string[], value?: boolean) {
    setError("");
    setBusy(true);
    try {
      await request("action", {
        action: name,
        ids,
        id: ids[0],
        value,
        confirm: name === "purge",
      });
      await refresh();
      setSelection(new Set());
      setConfirm(null);
      if (["delete", "restore", "purge"].includes(name)) setDetailId(null);
      setNotice(
        (
          {
            delete: "已移到回收站，可在筛选中恢复",
            restore: "已从回收站恢复",
            purge: "已永久删除",
            archived: value ? "已归档" : "已取消归档",
            favorite: value ? "已收藏" : "已取消收藏",
          } as Record<string, string>
        )[name] ?? "已完成",
      );
      if (draft.sourceId && (snapshot?.apiVersion ?? 0) < 4)
        throw Error("请先重新打开DSH，加载支持图生图的新插件服务");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }
  const jobs = snapshot?.jobs ?? [],
    running = jobs.filter((j) => active(j) && !j.deleted),
    health = snapshot?.health;
  const visible = jobs.filter((job) =>
    galleryMatches(job, filter, privacy, query),
  );
  const detail = jobs.find((j) => j.id === detailId),
    mode = snapshot?.mode ?? "local",
    remote = mode === "remote",
    referenceId = draft.maskEnabled
      ? draft.maskSourceId || draft.sourceId
      : draft.sourceId,
    referenceName = draft.maskEnabled
      ? draft.maskSourceName || draft.sourceName
      : draft.sourceName;
  const status = !snapshot
    ? "连接中"
    : remote
      ? health?.busy ? "远程正在创作" : health?.loaded ? "远程模型已就绪" : health?.ssh_status === "disconnected" ? "远程待调用 · SSH 未连接" : "远程按需启动"
      : health?.busy
        ? "正在创作"
        : health?.loaded
          ? "模型已就绪"
          : "按需启动";
  const toggle = (id: string) =>
    setSelection((old) => {
      const next = new Set(old);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });
  const reuse = (job: Job, asReference = false) => {
    update(reuseDraft(job, asReference));
    remember(job.id);
    setDetailId(null);
    setView("create");
  };
  const save = async (id: string) => {
    try {
      await download(id);
    } catch (e) {
      setError(String(e));
    }
  };
  const card = (job: Job) => (
                <article
                  className={`q2-card ${selection.has(job.id) ? "selected" : ""}`}
                  key={job.id}
                >
                  <button
                    className="q2-thumb"
                    aria-label={
                      selecting
                        ? `选择图片：${job.prompt}`
                        : `查看图片：${job.prompt}`
                    }
                    aria-pressed={selecting ? selection.has(job.id) : undefined}
                    onClick={() =>
                      selecting ? toggle(job.id) : setDetailId(job.id)
                    }
                  >
                    {job.status === "complete" ? (
                      <img
                        src={imageURL(job.id)}
                        alt={job.prompt}
                        loading="lazy"
                        width={job.width}
                        height={job.height}
                      />
                    ) : (
                      <div className="q2-task">
                        <Image size={24} />
                        <strong>{statusLabel(job.status)}</strong>
                        {active(job) && (
                          <div
                            className={`q2-progress ${job.source === "remote" && !job.progress_supported ? "q2-indeterminate" : ""}`}
                          >
                            <i
                              style={
                                job.source === "remote" && !job.progress_supported
                                  ? undefined
                                  : {
                                      width: `${Math.min(100, Math.max(3, ((job.step ?? 0) / (job.sampling_steps ?? job.steps)) * 100))}%`,
                                    }
                              }
                            />
                          </div>
                        )}
                        <span>
                          {job.source === "remote" && !job.progress_supported && active(job)
                            ? "远程服务处理中"
                            : job.status === "running"
                              ? `${job.step ?? 0} / ${job.sampling_steps ?? job.steps} 步`
                              : (job.error ?? "任务已记录")}
                        </span>
                      </div>
                    )}
                    {selecting && (
                      <span className="q2-check">
                        {selection.has(job.id) && <Check size={13} />}
                      </span>
                    )}
                    {job.archived && (
                      <span className="q2-archived">已归档</span>
                    )}
                  </button>
                  <div className="q2-caption">
                    <span title={job.prompt}>{job.prompt}</span>
                    <button
                      aria-label={job.favorite ? "取消收藏" : "收藏图片"}
                      aria-pressed={Boolean(job.favorite)}
                      onClick={() =>
                        void action("favorite", [job.id], !job.favorite)
                      }
                    >
                      <Star
                        size={13}
                        fill={job.favorite ? "currentColor" : "none"}
                      />
                    </button>
                  </div>
                </article>
  );

  const ids = [...selection],
    allSelected =
      visible.length > 0 && visible.every((j) => selection.has(j.id));
  return (
    <section className="q2 q2-studio" aria-label="图像工坊">
      <style>{STYLE}</style>
      <header className="q2-brand">
        <nav className="q2-nav" aria-label="工作室视图">
          <button
            aria-pressed={view === "gallery"}
            onClick={() => setView("gallery")}
          >
            图库
          </button>
          <button
            aria-pressed={view === "create"}
            onClick={() => setView("create")}
          >
            创作
          </button>
          {health?.loaded && !health.busy && (!remote || snapshot?.remoteAdvanced) && (
            <button
              className="q2-unload"
              onClick={() => void action("unload", [])}
            >
              释放内存
            </button>
          )}
        </nav>
        <div className="q2-status">
          <i className={running.length ? "working" : ""} />
          {status}
        </div>
      </header>
      {resourcesOpen && <ResourceManager onClose={closeResources} />}
      {health?.connection_error && <div role="status" className="q2-alert">{health.connection_error}。模型卸载未确认，SSH 连接已保留并会重试。</div>}
      {connectionError && (
        <div role="status" className="q2-alert">
          {connectionError}
        </div>
      )}
      {error && (
        <div role="alert" className="q2-alert">
          {error}
          <button aria-label="关闭提示" onClick={() => setError("")}>
            <X size={13} />
          </button>
        </div>
      )}
      {notice && (
        <div role="status" className="q2-notice">
          {notice}
          <button aria-label="关闭操作提示" onClick={() => setNotice("")}>
            <X size={12} />
          </button>
        </div>
      )}
      {view === "create" ? (
        <div className="q2-create">
          <CreationPreview
            job={jobs.find((j) => j.id === selectedId && !j.deleted)}
            history={historyIds
              .map((id) => jobs.find((j) => j.id === id && !j.deleted))
              .filter((j): j is Job => Boolean(j))}
            remote={remote && !snapshot?.remoteAdvanced}
            clear={clearPreview}
            favorite={(job) => void action("favorite", [job.id], !job.favorite)}
            select={chooseResult}
            reuse={reuse}
            reference={(j) => reuse(j, true)}
            save={(id) => void save(id)}
            cancel={(id) => void action("cancel", [id])}
          />
          <div className="q2-editor">
            <div className="q2-editor-scroll">
              {castGroups.length > 0 && (
                <div className="q2-cast-row">
                  <span className="q2-field-title">从分组开始</span>
                  <select
                    aria-label="从分组开始"
                    value={draft.castId ?? ""}
                    onChange={(e) => {
                      const chosen = castGroups.find((g) => g.id === e.target.value);
                      update({
                        castId: e.target.value,
                        castLabel: chosen?.label ?? "",
                        // 分组自带参考图，手选的图必须清空，避免两套来源打架
                        ...(e.target.value
                          ? {
                              sourceId: "",
                              sourceName: "",
                              additionalSourceIds: [],
                              additionalSourceNames: [],
                              controlId: "",
                              controlEnabled: false,
                              maskId: "",
                              maskEnabled: false,
                              maskSourceId: "",
                              maskSourceName: "",
                            }
                          : {}),
                      });
                    }}
                  >
                    <option value="">不使用（手动选图）</option>
                    {castGroups.map((g) => (
                      <option key={g.id} value={g.id}>
                        {g.label}（{g.count} 张）
                      </option>
                    ))}
                  </select>
                  {draft.castId && (
                    <small className="q2-muted">
                      参考图与提示词段由分组自动展开；手选图已清空
                    </small>
                  )}
                </div>
              )}
              <label className="q2-prompt-label">
                画面描述
                <textarea
                  aria-label="画面描述"
                  value={draft.prompt}
                  placeholder="一座山间小屋，晨雾与松林，柔和的胶片光影…"
                  onChange={(e) => update({ prompt: e.target.value })}
                  onKeyDown={(e) => {
                    if (
                      (e.metaKey || e.ctrlKey) &&
                      e.key === "Enter" &&
                      !busy &&
                      !retry
                    ) {
                      e.preventDefault();
                      void submit();
                    }
                  }}
                />
              </label>
              {referenceId && (
                <div className="q2-reference" aria-label="参考图设置">
                  <div className="q2-reference-head">
                    <img src={imageURL(referenceId)} alt="参考图" />
                    <div>
                      <span>{referenceName || "参考图"}</span>
                      <small>
                        {draft.maskEnabled
                          ? "局部重绘的原图 · 蒙版黑色区域保留"
                          : "以这张图的构图与色彩为起点"}
                      </small>
                    </div>
                    <button
                      aria-label="移除参考图"
                      onClick={() =>
                        update({
                          sourceId: "",
                          sourceName: "",
                          additionalSourceIds: [],
                          additionalSourceNames: [],
                          maskId: "",
                          maskEnabled: false,
                          maskSourceId: "",
                          maskSourceName: "",
                        })
                      }
                    >
                      <X />
                    </button>
                  </div>
                  {!draft.maskEnabled && (
                    <>
                      <label>
                        变化幅度{" "}
                        <span>{Math.round(draft.changeStrength * 100)}%</span>
                        <input
                          aria-label="变化幅度"
                          type="range"
                          min="5"
                          max="95"
                          step="5"
                          value={draft.changeStrength * 100}
                          onChange={(e) =>
                            update({
                              changeStrength: Number(e.target.value) / 100,
                            })
                          }
                        />
                      </label>
                      <small>
                        越低越接近原图，越高变化越多。请描述目标画面；此模式不保证精准局部编辑。
                      </small>
                    </>
                  )}
                </div>
              )}
              <div className="q2-options">
                <div className="q2-option-label">画面比例</div>
                <div className="q2-presets" aria-label="画面比例">
                  {ASPECT_RATIOS.map((ratio) => {
                    const current = ratioForSize(draft.size);
                    const active = current.label === ratio.label;
                    return (
                      <button
                        aria-pressed={active}
                        // 切比例时把尺寸一起搬到该比例的阶梯上，两个控件永远同步。
                        onClick={() =>
                          update({
                            size: normalizeSize(ratio, draft.size),
                          })
                        }
                        key={ratio.label}
                      >
                        {ratio.label}
                      </button>
                    );
                  })}
                </div>
                <section className="q2-advanced" aria-label="生成参数">
                  <div className="q2-parameter-heading">
                    <span>生成参数</span>
                    <button
                      className="q2-advanced-link"
                      onClick={() => setAdvancedOpen(true)}
                    >
                      <SlidersHorizontal />
                      高级设置
                    </button>
                  </div>
                  <div className="q2-param-grid">
                    <label>
                      尺寸
                      <select
                        aria-label="画面尺寸"
                        value={draft.size}
                        onChange={(e) => update({ size: e.target.value })}
                      >
                        {ratioForSize(draft.size).sizes.map((s, tier) => {
                          const [w = 0, h = 0] = s.split("x").map(Number);
                          const mp = ((w * h) / 1e6).toFixed(2);
                          const name = SIZE_TIERS[tier] ?? "";
                          return (
                            <option value={s} key={s}>
                              {`${name}　${w} × ${h}　${mp}MP`}
                            </option>
                          );
                        })}
                      </select>
                    </label>
                    {snapshot?.mode === "remote" && <label>
                      生图档位
                      <select aria-label="生图档位" value={draft.imageMode ?? "default"}
                        onChange={e => update({imageMode: e.target.value as NonNullable<Draft["imageMode"]>})}>
                        <option value="default">跟随设置（{snapshot.remoteImageMode === "turbo" ? "纯文生图 Turbo" : "质量"}）</option>
                        <option value="turbo">Turbo · 固定 8 步</option>
                        <option value="quality">质量 · 自选步数</option>
                      </select>
                    </label>}
                    <label>
                      <span className="q2-field-title">
                        {snapshot?.mode === "remote" ? "质量档步数" : "步数"}
                        <ParameterHelp
                          name="步数"
                          text={
                            snapshot?.mode === "remote"
                              ? STEPS_HELP
                              : "本机 Turbo 蒸馏权重的设计采样点为 8 步。调高不会增加真实细节，只会放大量化噪声，让皮肤出现发霉感；需要更多细节请用 LoRA 或提高分辨率。"
                          }
                        />
                      </span>
                      <input
                        aria-label="生成步数"
                        type="number"
                        min="1"
                        max="60"
                        readOnly={snapshot?.mode !== "remote"}
                        value={draft.steps}
                        onChange={(e) =>
                          update({ steps: Number(e.target.value) })
                        }
                      />
                    </label>
                    <label>
                      <span className="q2-field-title">
                        种子
                        <ParameterHelp name="种子" text={SEED_HELP} />
                      </span>
                      <input
                        aria-label="随机种子"
                        inputMode="numeric"
                        placeholder="随机"
                        value={draft.seed}
                        onChange={(e) => update({ seed: e.target.value })}
                      />
                    </label>
                  </div>
                </section>
              </div>
            </div>
            <div className="q2-submit">
              {running.some((j) => j.id !== selectedId) && (
                <div className="q2-live-tasks" aria-label="后台生图任务">
                  {running
                    .filter((j) => j.id !== selectedId)
                    .map((j) => (
                      <button key={j.id} onClick={() => remember(j.id)}>
                        {statusLabel(j.status)} · {j.step ?? 0}/
                        {j.sampling_steps ?? j.steps} 步
                      </button>
                    ))}
                </div>
              )}
              {(enabledLoraCount > 0 ||
                draft.controlEnabled ||
                draft.maskEnabled) && (
                <button
                  className="q2-advanced-summary"
                  onClick={() => setAdvancedOpen(true)}
                >
                  <SlidersHorizontal />
                  {[
                    enabledLoraCount ? `LoRA ${enabledLoraCount}` : "",
                    draft.controlEnabled ? "结构控制" : "",
                    draft.maskEnabled ? "局部重绘" : "",
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </button>
              )}
              <p>
                {remote
                  ? "由你配置的远程 Qwen 服务生成"
                  : "本机 Qwen Image · MLX"}{" "}
                · {privacy ? "默认存入隐私图库" : "自动保存"}
              </p>
              {retry && (
                <div className="q2-retry">
                  <button disabled={busy} onClick={() => void submit(true)}>
                    确认上次提交 / 重试
                  </button>
                  <button
                    disabled={busy}
                    onClick={() => {
                      localStorage.removeItem(RECEIPT);
                      setRetry(false);
                      setError(
                        "已清除提交收据，请先检查图库是否已有任务，避免重复生成。",
                      );
                    }}
                  >
                    放弃重试
                  </button>
                </div>
              )}
              <button
                className="q2-primary"
                disabled={
                  busy ||
                  retry ||
                  !snapshot ||
                  !draft.prompt.trim() ||
                  running.length >= 4
                }
                onClick={() => void submit()}
              >
                {busy ? (
                  <LoaderCircle size={17} className="q2-spin" />
                ) : (
                  <ArrowUp size={17} />
                )}
                {draft.sourceId ? "生成变体" : "生成图片"} <small>{typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘ ↵" : "Ctrl ↵"}</small>
              </button>
            </div>
          </div>
        </div>
      ) : (
        <>
          <div className="q2-toolbar">
            <label className="q2-search">
              <Search size={14} />
              <input
                aria-label="搜索图片"
                placeholder="搜索画面…"
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  setSelection(new Set());
                }}
              />
            </label>
            {/* 原生 select 的宽度取最宽的 option，短文案（收藏）会被撑出空白、
                箭头飞到远端。这里用可见文案 + 箭头承担宽度，原生 select 透明覆盖。 */}
            <label className="q2-filter">
              <span>{GALLERY_FILTERS.find((f) => f.value === filter)?.label ?? ""}</span>
              <ChevronDown size={13} aria-hidden="true" />
              <select
                aria-label="图库筛选"
                value={filter}
                onChange={(e) => {
                  setFilter(e.target.value);
                  setSelection(new Set());
                }}
              >
                {GALLERY_FILTERS.filter((f) =>
                  f.privateOnly ? privacy : f.publicOnly ? !privacy : true,
                ).map((f) => (
                  <option key={f.value} value={f.value}>
                    {f.label}
                  </option>
                ))}
              </select>
            </label>
            <button
              aria-pressed={selecting}
              onClick={() => {
                setSelecting(!selecting);
                setSelection(new Set());
              }}
            >
              {selecting ? "完成" : "选择"}
            </button>
            <button onClick={() => setResourcesOpen(true)}>资源库</button>
          </div>
          {privacy && filter === "private" && (
            <p className="q2-gallery-hint">
              未收藏的作品只在这里显示。点击星标后，会移入收藏图库。
            </p>
          )}
          {selecting && (
            <div className="q2-batch" role="toolbar" aria-label="批量操作">
              <button
                onClick={() =>
                  setSelection(
                    allSelected ? new Set() : new Set(visible.map((j) => j.id)),
                  )
                }
              >
                <Check size={13} />
                {allSelected ? "取消全选" : "全选当前结果"}
              </button>
              <span>已选 {ids.length}</span>
              {filter === "trash" ? (
                <>
                  <button
                    disabled={!ids.length || busy}
                    onClick={() => void action("restore", ids)}
                  >
                    恢复
                  </button>
                  <button
                    className="q2-danger"
                    disabled={!ids.length || busy}
                    onClick={() => setConfirm({ action: "purge", ids })}
                  >
                    彻底删除
                  </button>
                </>
              ) : (
                <>
                  <button
                    disabled={!ids.length || busy}
                    onClick={() =>
                      void action("favorite", ids, filter !== "favorites")
                    }
                  >
                    <Star />
                    {filter === "favorites" ? "取消收藏" : "收藏"}
                  </button>
                  <button
                    disabled={!ids.length || busy}
                    onClick={() =>
                      void action("archived", ids, filter !== "archived")
                    }
                  >
                    {filter === "archived" ? "取消归档" : "归档"}
                  </button>
                  <button
                    className="q2-danger"
                    disabled={!ids.length || busy}
                    onClick={() => setConfirm({ action: "delete", ids })}
                  >
                    删除
                  </button>
                </>
              )}
            </div>
          )}
          {running.length > 0 && (
            <div className="q2-running">
              <LoaderCircle size={14} className="q2-spin" />
              <span>{running.length} 个任务正在创作</span>
              <small>离开也会继续</small>
            </div>
          )}
          <div className="q2-gallery-scroll">
            <div className="q2-timeline">
                {groupByDay(visible).map((group) => {
                  const open = !collapsed.has(group.key);
                  return (
                    <section className="q2-day" key={group.key}>
                      <button
                        className="q2-day-head"
                        aria-expanded={open}
                        onClick={() =>
                          setCollapsed((prev) => {
                            const next = new Set(prev);
                            if (next.has(group.key)) next.delete(group.key);
                            else next.add(group.key);
                            return next;
                          })
                        }
                      >
                        <ChevronDown
                          size={14}
                          style={
                            open ? undefined : { transform: "rotate(-90deg)" }
                          }
                        />
                        <span>{group.label}</span>
                        <small>{group.items.length} 张</small>
                      </button>
                      {open && (
                        <div className="q2-masonry">
                          {group.items.map((job) => card(job))}
                        </div>
                      )}
                    </section>
                  );
                })}
            </div>
            {!visible.length && (
              <div className="q2-empty">
                <Image size={28} />
                <h3>
                  {filter === "trash"
                    ? "回收站是空的"
                    : query
                      ? "没有找到这幅画面"
                      : filter === "favorites"
                        ? "还没有收藏"
                        : filter === "private"
                          ? "隐私图库是空的"
                          : "留一点空间给想象"}
                </h3>
                <p>
                  {filter === "trash"
                    ? "删除的图片可以在这里恢复。"
                    : filter === "favorites"
                      ? "点击作品的星标，即可在这里查看。"
                      : privacy
                        ? "新生成的作品默认进入隐私图库，收藏后移入普通图库。"
                        : "从一句描述开始，作品会自动出现在这里。"}
                </p>
                {filter !== "trash" && (
                  <button onClick={() => setView("create")}>
                    <Plus size={14} />
                    创作第一张
                  </button>
                )}
              </div>
            )}
          </div>
        </>
      )}
      {advancedOpen && (
        <AdvancedSettings
          draft={draft}
          update={update}
          nativeEdit={Boolean(snapshot?.referenceEditSupported)}
          remote={remote && !snapshot?.remoteAdvanced}
          ready={(snapshot?.apiVersion ?? 0) >= 6}
          close={closeAdvanced}
          plan={pendingPlan}
          confirmPlan={confirmPendingPlan}
          dismissPlan={dismissPendingPlan}
        />
      )}
      {detail && (
        <div
          className="q2-overlay"
          role="dialog"
          aria-modal="true"
          aria-label="图片详情"
        >
          <div className="q2-detail">
            <header>
              <button
                ref={closeRef}
                aria-label="关闭详情"
                onClick={() => setDetailId(null)}
              >
                <ArrowLeft size={17} />
              </button>
              <span>
                {detail.deleted
                  ? "回收站"
                  : detail.archived
                    ? "已归档"
                    : "作品详情"}
              </span>
              <button
                aria-label="下载原图"
                disabled={detail.status !== "complete"}
                onClick={() => void save(detail.id)}
              >
                <Download size={17} />
              </button>
            </header>
            <div className="q2-detail-scroll">
              {detail.status === "complete" ? (
                <img
                  className="q2-original"
                  src={imageURL(detail.id)}
                  alt={detail.prompt}
                />
              ) : (
                <div className="q2-task">
                  <strong>{statusLabel(detail.status)}</strong>
                  <span>
                    {detail.error ??
                      `${detail.step ?? 0}/${detail.sampling_steps ?? detail.steps}`}
                  </span>
                </div>
              )}
              <div className="q2-detail-copy">
                <span className="q2-eyebrow">PROMPT</span>
                <p>{detail.prompt}</p>
                <div className="q2-metadata">
                  <span>
                    {detail.width} × {detail.height}
                  </span>
                  <span>{detail.steps} 步</span>
                  <span>种子 {detail.seed}</span>
                  {detail.elapsed_seconds ? (
                    <span>{Math.round(detail.elapsed_seconds)} 秒</span>
                  ) : null}
                  {detail.image_mode && <span>{detail.image_mode}</span>}
                  {detail.guidance !== undefined && (
                    <span>guidance {detail.guidance}</span>
                  )}
                  {detail.scheduler && <span>{detail.scheduler}</span>}
                  {detail.source && <span>{detail.source}</span>}
                </div>
                {(detail.lora_names?.length || detail.lora_paths?.length) && (
                  <div className="q2-detail-extra">
                    <span className="q2-eyebrow">LORA</span>
                    <div className="q2-metadata">
                      {(detail.lora_names ?? detail.lora_paths ?? []).map(
                        (name, index) => (
                          <span key={`${name}-${index}`}>
                            {name.split("/").pop()} @{" "}
                            {detail.lora_scales?.[index] ?? 1}
                          </span>
                        ),
                      )}
                    </div>
                  </div>
                )}
                {(detail.source_image_id ||
                  detail.source_image_ids?.length ||
                  detail.change_strength !== undefined ||
                  detail.reference_mode) && (
                  <div className="q2-detail-extra">
                    <span className="q2-eyebrow">参考图</span>
                    <div className="q2-metadata">
                      {detail.reference_mode && (
                        <span>{detail.reference_mode}</span>
                      )}
                      {detail.change_strength !== undefined && (
                        <span>强度 {detail.change_strength}</span>
                      )}
                      {detail.source_image_id && (
                        <span>{detail.source_image_id.slice(0, 8)}</span>
                      )}
                      {(detail.source_image_ids ?? []).map((id, index) => (
                        <span key={id}>
                          图{index + 1} {id.slice(0, 8)}
                        </span>
                      ))}
                      {detail.mask_image_id && <span>含蒙版</span>}
                      {detail.controlnet_image_id && <span>含控制图</span>}
                    </div>
                  </div>
                )}
                {detail.error && (
                  <p className="q2-gallery-hint">错误：{detail.error}</p>
                )}
              </div>
            </div>
            <footer>
              {active(detail) ? (
                <button onClick={() => void action("cancel", [detail.id])}>
                  取消任务
                </button>
              ) : detail.deleted ? (
                <>
                  <button onClick={() => void action("restore", [detail.id])}>
                    <RotateCcw size={14} />
                    恢复
                  </button>
                  <button
                    className="q2-danger"
                    onClick={() =>
                      setConfirm({ action: "purge", ids: [detail.id] })
                    }
                  >
                    彻底删除
                  </button>
                </>
              ) : (
                <>
                  <button onClick={() => reuse(detail)}>
                    <RotateCcw size={14} />
                    复用参数
                  </button>
                  {detail.status === "complete" && (!remote || snapshot?.remoteAdvanced) && (
                    <button onClick={() => reuse(detail, true)}>
                      用作参考
                    </button>
                  )}
                  <button
                    aria-label={detail.archived ? "取消归档" : "归档图片"}
                    onClick={() =>
                      void action("archived", [detail.id], !detail.archived)
                    }
                  >
                    <Archive size={15} />
                  </button>
                  <button
                    className="q2-danger"
                    aria-label="删除图片"
                    onClick={() =>
                      setConfirm({ action: "delete", ids: [detail.id] })
                    }
                  >
                    <Trash2 size={15} />
                  </button>
                </>
              )}
            </footer>
          </div>
        </div>
      )}
      {confirm && (
        <div
          className="q2-confirm-backdrop"
          role="alertdialog"
          aria-modal="true"
          aria-label="确认删除"
        >
          <div className="q2-confirm">
            <Trash2 size={23} />
            <h3>
              {confirm.action === "purge" ? "永久删除" : "删除"}{" "}
              {confirm.ids.length} 张图片？
            </h3>
            <p>
              {confirm.action === "purge"
                ? "原图和任务文件将永久删除，此操作无法撤销。"
                : "图片将移到回收站，可以从图库筛选中恢复。已归档的图片也可以删除。"}
            </p>
            <div className="q2-actions">
              <button ref={closeRef} onClick={() => setConfirm(null)}>
                取消
              </button>
              <button
                className="q2-danger-fill"
                disabled={busy}
                onClick={() => void action(confirm.action, confirm.ids)}
              >
                {confirm.action === "purge" ? "永久删除" : "移到回收站"}
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
