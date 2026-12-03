import { useCallback, useEffect, useMemo, useState } from "react";
import { Check, ChevronRight, Pencil, Plus, RefreshCw, Trash2, X } from "lucide-react";
import type { Resource } from "../resources.js";
import {
  CAST_ROLES,
  ROLE_LABEL,
  ROLE_ORDER,
  type CastRole,
} from "../cast-shared.js";
import { imageURL, request } from "./api.js";
import { ParameterHelp } from "./parameter-help.js";

interface CastMemberView {
  assetId: string;
  role: CastRole;
  rank: number;
  tags?: string[];
  note?: string;
}
interface CastGroupView {
  id: string;
  label: string;
  aliases: string[];
  members: CastMemberView[];
  prompt: Partial<Record<CastRole, string>> & { banned?: string[] };
  loras: Array<{ path: string; scale: number }>;
  size?: string;
  note?: string;
  updatedAt: string;
}
interface CastBookView {
  schemaVersion: 1;
  revision: number;
  groups: CastGroupView[];
  issues?: Array<{ level: "error" | "warning"; group: string; message: string }>;
}

interface Draft {
  id?: string;
  label: string;
  aliases: string;
  note: string;
  size: string;
  /** 每个 role 的提示词模板；留空表示使用内置默认句式。 */
  templates: Partial<Record<CastRole, string>>;
  banned: string;
  members: CastMemberView[];
}

const emptyDraft = (): Draft => ({
  label: "",
  aliases: "",
  note: "",
  size: "",
  templates: {},
  banned: "",
  members: [],
});

const toDraft = (group: CastGroupView): Draft => {
  const { banned, ...templates } = group.prompt;
  return {
    id: group.id,
    label: group.label,
    aliases: group.aliases.join("，"),
    note: group.note ?? "",
    size: group.size ?? "",
    templates: { ...templates },
    banned: (banned ?? []).join("\n"),
    members: group.members.map((m) => ({ ...m })),
  };
};

/** 组内按角色分桶，按固定顺序输出。 */
function bucketize(members: CastMemberView[]) {
  const buckets = new Map<CastRole, CastMemberView[]>();
  for (const role of ROLE_ORDER)
    buckets.set(role, members.filter((m) => m.role === role));
  return [...buckets.entries()].filter(([, list]) => list.length > 0);
}

const NEW_TAG = "__new";

export function CastManager({
  catalog,
  disabled,
  onChanged,
  reloadToken,
}: {
  catalog: Resource[];
  disabled: boolean;
  onChanged(): void;
  /** 外部（如导入后加入分组）改动分组数据时递增，触发重新拉取。 */
  reloadToken?: number;
}) {
  const [book, setBook] = useState<CastBookView | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<CastGroupView | null>(null);
  /** 正在为哪个成员新建标签（下拉里选「＋ 新建」时进入）。 */
  const [tagging, setTagging] = useState<string | null>(null);
  const [tagInput, setTagInput] = useState("");
  /** 各分组的展开状态；默认收起，只留头部与缩略预览，点箭头展开。 */
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});

  const refresh = useCallback(
    () =>
      request<CastBookView>("cast?check=1")
        .then((value) => {
          setBook(value);
          setError("");
        })
        .catch((e) => setError(e instanceof Error ? e.message : String(e))),
    [],
  );
  useEffect(() => {
    void refresh();
  }, [refresh]);
  useEffect(() => {
    if (reloadToken !== undefined && reloadToken > 0) void refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reloadToken]);

  const byId = useMemo(() => new Map(catalog.map((r) => [r.id, r])), [catalog]);
  const candidates = useMemo(
    () => catalog.filter((r) => r.kind !== "lora" && r.kind !== "mask"),
    [catalog],
  );
  const groups = book?.groups ?? [];

  /** 全库已用过的标签，作为下拉候选。 */
  const knownTags = useMemo(() => {
    const set = new Set<string>();
    for (const group of book?.groups ?? [])
      for (const member of group.members)
        for (const tag of member.tags ?? []) set.add(tag);
    for (const member of draft?.members ?? [])
      for (const tag of member.tags ?? []) set.add(tag);
    return [...set].sort((a, b) => a.localeCompare(b, "zh"));
  }, [book, draft]);

  async function save() {
    if (!draft || !book) return;
    setBusy(true);
    setError("");
    try {
      await request("cast", {
        action: "save",
        revision: book.revision,
        ...(draft.id ? { id: draft.id } : {}),
        label: draft.label,
        aliases: draft.aliases.split(/[,，]/).map((s) => s.trim()).filter(Boolean),
        note: draft.note || undefined,
        size: draft.size || undefined,
        prompt: {
          ...draft.templates,
          banned: draft.banned.split("\n").map((s) => s.trim()).filter(Boolean),
        },
        members: draft.members,
      });
      setDraft(null);
      setTagging(null);
      await refresh();
      onChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function remove(group: CastGroupView) {
    if (!book) return;
    setBusy(true);
    setError("");
    try {
      await request("cast", {
        action: "delete",
        revision: book.revision,
        id: group.id,
        confirm: true,
      });
      setPendingDelete(null);
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  function toggleMember(assetId: string) {
    setDraft((current) => {
      if (!current) return current;
      if (current.members.some((m) => m.assetId === assetId))
        return { ...current, members: current.members.filter((m) => m.assetId !== assetId) };
      return {
        ...current,
        members: [...current.members, { assetId, role: "face", rank: 1 }],
      };
    });
  }

  function setRole(assetId: string, role: CastRole) {
    setDraft((current) =>
      current
        ? {
            ...current,
            members: current.members.map((m) =>
              m.assetId === assetId ? { ...m, role } : m,
            ),
          }
        : current,
    );
  }

  function addTag(assetId: string, raw: string) {
    const tag = raw.trim();
    if (!tag) return;
    setDraft((current) =>
      current
        ? {
            ...current,
            members: current.members.map((m) =>
              m.assetId === assetId
                ? { ...m, tags: [...new Set([...(m.tags ?? []), tag])].slice(0, 12) }
                : m,
            ),
          }
        : current,
    );
  }

  function removeTag(assetId: string, tag: string) {
    setDraft((current) =>
      current
        ? {
            ...current,
            members: current.members.map((m) =>
              m.assetId === assetId
                ? { ...m, tags: (m.tags ?? []).filter((t) => t !== tag) }
                : m,
            ),
          }
        : current,
    );
  }

  const closeDraft = () => {
    setDraft(null);
    setTagging(null);
    setTagInput("");
  };

  return (
    <section>
      <div className="q2-effect-heading">
        <h3 className="q2-field-title">
          分组
          <span className="q2-effect-tag">{groups.length}</span>
          <ParameterHelp
            name="分组"
            text="一个分组 = 一个主体的全部素材。组内按角色分小桶：可以同时放 3 张脸、2 张身材、1 个场景，不要求角色齐全。角色是预设闭集（决定 AI 用哪句提示词），标签是自由文本（只用于你自己检索，不进提示词）。同一张脸可以出现在多个分组里，配不同身材或场景。"
          />
        </h3>
        <div className="q2-import-toolbar">
          <button
            type="button"
            disabled={busy || disabled || !book}
            onClick={() => setDraft(emptyDraft())}
          >
            <Plus />
            新建分组
          </button>
          <button type="button" disabled={busy} onClick={() => void refresh()}>
            <RefreshCw />
            刷新
          </button>
        </div>
      </div>

      {error && (
        <p className="q2-effect-error" role="alert">
          {error}
        </p>
      )}

      {book?.issues && book.issues.length > 0 && (
        <p className="q2-effect-note" role="status">
          {book.issues.slice(0, 6).map((i) => `${i.group}：${i.message}`).join("；")}
          {book.issues.length > 6 ? `；等 ${book.issues.length} 条` : ""}
        </p>
      )}

      {book && groups.length === 0 && (
        <p className="q2-muted">
          还没有分组。新建一个，把同一个人的脸、身材、场景都放进去——组内会自动按角色分桶。
        </p>
      )}

      {groups.map((group) => {
        const open = Boolean(expanded[group.id]);
        return (
          <article key={group.id} className="q2-cast-card" data-open={open}>
            <header className="q2-cast-cardhead">
              <button
                type="button"
                className="q2-cast-toggle"
                aria-expanded={open}
                aria-label={(open ? "收起 " : "展开 ") + group.label}
                onClick={() =>
                  setExpanded((prev) => ({ ...prev, [group.id]: !open }))
                }
              >
                <ChevronRight size={15} className="q2-cast-chevron" />
                <strong>{group.label}</strong>
                <span className="q2-effect-tag">{group.members.length} 张</span>
                {group.aliases.length > 0 && (
                  <small className="q2-muted" style={{ fontSize: ".78em" }}>
                    {group.aliases.join("/")}
                  </small>
                )}
              </button>
              {!open && (
                <span className="q2-cast-preview">
                  {group.members.slice(0, 10).map((m) => (
                    <img
                      key={m.assetId}
                      src={imageURL(m.assetId)}
                      alt=""
                      loading="lazy"
                    />
                  ))}
                </span>
              )}
              <div className="q2-import-toolbar">
                <button
                  type="button"
                  aria-label={"编辑 " + group.label}
                  disabled={busy}
                  onClick={() => setDraft(toDraft(group))}
                >
                  <Pencil />
                </button>
                <button
                  type="button"
                  aria-label={"删除 " + group.label}
                  disabled={busy}
                  onClick={() => setPendingDelete(group)}
                >
                  <Trash2 />
                </button>
              </div>
            </header>
            {open && (
              <div className="q2-cast-bodywrap">
                {group.members.length === 0 ? (
                  <span className="q2-cast-empty">
                    还没有成员，点右侧编辑从资源库选择。
                  </span>
                ) : (
                  bucketize(group.members).map(([role, list]) => (
                    <div className="q2-cast-bucket" key={role}>
                      <small>
                        {ROLE_LABEL[role]} · {list.length}
                      </small>
                      <div className="q2-cast-thumbs">
                        {list.map((m) => {
                          const tags = m.tags ?? [];
                          const name =
                            byId.get(m.assetId)?.name ?? m.assetId.slice(0, 8);
                          return (
                            <figure
                              className="q2-cast-thumb"
                              key={m.assetId}
                              title={name + (tags.length ? ` · ${tags.join("/")}` : "")}
                              style={{ margin: 0 }}
                            >
                              <img src={imageURL(m.assetId)} alt={name} loading="lazy" />
                              {tags.length > 0 && <em>{tags.join("/")}</em>}
                            </figure>
                          );
                        })}
                      </div>
                    </div>
                  ))
                )}
              </div>
            )}
          </article>
        );
      })}

      {/* 新建 / 编辑：全局小窗弹窗 */}
      {draft && (
        <div
          className="q2-cast-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label={draft.id ? "编辑分组" : "新建分组"}
          onClick={(e) => {
            if (e.target === e.currentTarget && !busy) closeDraft();
          }}
        >
          <div className="q2-cast-modal">
            <header>
              <h3>{draft.id ? `编辑分组 · ${draft.label || ""}` : "新建分组"}</h3>
              <div className="q2-import-toolbar">
                <button type="button" disabled={busy} onClick={closeDraft}>
                  <X />
                  取消
                </button>
                <button
                  type="button"
                  className="q2-primary"
                  disabled={busy || !draft.label.trim()}
                  onClick={() => void save()}
                >
                  <Check />
                  保存
                </button>
              </div>
            </header>

            <div className="q2-cast-body">
              <div className="q2-cast-fields">
                <label>
                  名称
                  <input
                    autoFocus
                    value={draft.label}
                    maxLength={40}
                    placeholder="例如 德妮"
                    disabled={busy}
                    onChange={(e) => setDraft({ ...draft, label: e.target.value })}
                  />
                </label>
                <label>
                  别名（逗号分隔）
                  <input
                    value={draft.aliases}
                    placeholder="deni，德妮"
                    disabled={busy}
                    onChange={(e) => setDraft({ ...draft, aliases: e.target.value })}
                  />
                </label>
                <label>
                  默认尺寸（可留空）
                  <input
                    value={draft.size}
                    placeholder="768x1376"
                    disabled={busy}
                    onChange={(e) => setDraft({ ...draft, size: e.target.value })}
                  />
                </label>
                <label>
                  禁用写法（每行一条，只作提醒）
                  <textarea
                    value={draft.banned}
                    placeholder={"eye contact\nsoft rounded belly"}
                    disabled={busy}
                    onChange={(e) => setDraft({ ...draft, banned: e.target.value })}
                  />
                </label>
              </div>

              <details className="q2-base-settings">
                <summary>提示词模板（高级，留空用默认句式）</summary>
                <p className="q2-muted" style={{ margin: "8px 0 0", fontSize: ".8em" }}>
                  每个角色对应一句提示词。可用 {"{{face}}"} {"{{body}}"} 等占位符指代该角色的首选图，
                  生成时会替换成真实的 {"<imageN>"}。留空即使用内置默认句式。
                </p>
                <div className="q2-advanced-fields" style={{ marginTop: 10 }}>
                  {ROLE_ORDER.map((role) => (
                    <label key={role}>
                      {ROLE_LABEL[role]}
                      <textarea
                        value={draft.templates[role] ?? ""}
                        placeholder={`留空 = 默认句式`}
                        disabled={busy}
                        onChange={(e) =>
                          setDraft({
                            ...draft,
                            templates: { ...draft.templates, [role]: e.target.value },
                          })
                        }
                      />
                    </label>
                  ))}
                </div>
              </details>

              <div>
                <span className="q2-field-title">
                  已选（{draft.members.length} 张）
                  <ParameterHelp
                    name="角色与标签"
                    text="角色决定这张图驱动提示词哪一句：脸→match exactly，身材→copy proportions，场景→background per。标签用于在同一角色里区分变体（侧脸/正面、全身/半身），出图时传 tags=[...] 筛选；标签不进提示词。"
                  />
                </span>
                <p className="q2-muted" style={{ margin: "4px 0 0", fontSize: ".8em" }}>
                  角色决定 AI 用哪句提示词；标签只是给你自己在同角色里挑图用（例如只取「侧脸」），可以不打。
                </p>
                {ROLE_ORDER.map((role) => {
                  const list = draft.members.filter((m) => m.role === role);
                  if (!list.length) return null;
                  return (
                    <div key={role} style={{ marginTop: 8 }}>
                      <small className="q2-muted">
                        {ROLE_LABEL[role]} · {list.length}
                      </small>
                      <div className="q2-lora-list" style={{ marginTop: 4 }}>
                        {list.map((m) => (
                          <div className="q2-cast-member" key={m.assetId}>
                            <img src={imageURL(m.assetId)} alt="" />
                            <span
                              className="q2-inline-check"
                              style={{ flex: "0 1 130px", minWidth: 80 }}
                            >
                              <span title={byId.get(m.assetId)?.name}>
                                {byId.get(m.assetId)?.name ?? m.assetId.slice(0, 8)}
                              </span>
                            </span>
                            <select
                              aria-label="角色"
                              value={m.role}
                              disabled={busy}
                              onChange={(e) => setRole(m.assetId, e.target.value as CastRole)}
                            >
                              {CAST_ROLES.map((r) => (
                                <option key={r} value={r}>
                                  {ROLE_LABEL[r]}
                                </option>
                              ))}
                            </select>
                            <span className="q2-cast-chips">
                              {(m.tags ?? []).map((tag) => (
                                <button
                                  key={tag}
                                  type="button"
                                  aria-label={`移除标签 ${tag}`}
                                  disabled={busy}
                                  onClick={() => removeTag(m.assetId, tag)}
                                >
                                  {tag} ×
                                </button>
                              ))}
                              {tagging === m.assetId ? (
                                <span className="q2-cast-newtag">
                                  <input
                                    autoFocus
                                    value={tagInput}
                                    placeholder="新标签"
                                    maxLength={24}
                                    disabled={busy}
                                    onChange={(e) => setTagInput(e.target.value)}
                                    onKeyDown={(e) => {
                                      if (e.key === "Enter") {
                                        addTag(m.assetId, tagInput);
                                        setTagInput("");
                                        setTagging(null);
                                      }
                                      if (e.key === "Escape") setTagging(null);
                                    }}
                                  />
                                  <button
                                    type="button"
                                    disabled={busy}
                                    onClick={() => {
                                      addTag(m.assetId, tagInput);
                                      setTagInput("");
                                      setTagging(null);
                                    }}
                                  >
                                    加
                                  </button>
                                </span>
                              ) : (
                                <select
                                  aria-label="选择标签"
                                  className="q2-cast-tagselect"
                                  title="给这张图打标签（只用于检索，不进提示词）"
                                  value=""
                                  disabled={busy}
                                  onChange={(e) => {
                                    const value = e.target.value;
                                    if (!value) return;
                                    if (value === NEW_TAG) {
                                      setTagging(m.assetId);
                                      setTagInput("");
                                      return;
                                    }
                                    addTag(m.assetId, value);
                                  }}
                                >
                                  <option value="">＋</option>
                                  {knownTags
                                    .filter((t) => !(m.tags ?? []).includes(t))
                                    .map((t) => (
                                      <option key={t} value={t}>
                                        {t}
                                      </option>
                                    ))}
                                  <option value={NEW_TAG}>＋ 新建标签…</option>
                                </select>
                              )}
                            </span>
                            <button
                              type="button"
                              aria-label="移出分组"
                              disabled={busy}
                              onClick={() => toggleMember(m.assetId)}
                            >
                              <X />
                            </button>
                          </div>
                        ))}
                      </div>
                    </div>
                  );
                })}
              </div>

              <div>
                <span className="q2-field-title">从资源库选择</span>
                <div className="q2-cast-picker" style={{ marginTop: 8 }}>
                  {candidates.length === 0 && (
                    <p className="q2-muted">资源库还是空的，先导入图片。</p>
                  )}
                  {candidates.map((resource) => {
                    const picked = draft.members.some((m) => m.assetId === resource.id);
                    return (
                      <button
                        type="button"
                        className="q2-cast-pick"
                        key={resource.id}
                        aria-pressed={picked}
                        title={resource.name}
                        disabled={busy}
                        onClick={() => toggleMember(resource.id)}
                      >
                        <img src={imageURL(resource.id)} alt="" loading="lazy" />
                        <span>{resource.name}</span>
                        <small>{resource.kind} · {resource.id.slice(0, 6)}</small>
                        {picked && <i className="q2-cast-mark">✓</i>}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {pendingDelete && (
        <div
          className="q2-confirm-backdrop"
          role="alertdialog"
          aria-modal="true"
          aria-label="确认删除分组"
        >
          <div className="q2-confirm">
            <Trash2 size={23} />
            <h3>删除分组「{pendingDelete.label}」？</h3>
            <p>只删除这份分组记录，资源库里的图片原样保留。</p>
            <div className="q2-actions">
              <button autoFocus onClick={() => setPendingDelete(null)}>
                取消
              </button>
              <button
                className="q2-danger-fill"
                disabled={busy}
                onClick={() => void remove(pendingDelete)}
              >
                删除分组
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
