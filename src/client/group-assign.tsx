import { useCallback, useEffect, useState } from "react";
import { Check, FolderPlus, X } from "lucide-react";
import type { InputAsset } from "../assets.js";
import {
  CAST_ROLES,
  ROLE_LABEL,
  type CastRole,
} from "../cast-shared.js";
import { imageURL, request } from "./api.js";

interface CastGroupBrief {
  id: string;
  label: string;
  members: unknown[];
}

/**
 * 导入完成后询问是否加入分组。
 *
 * 与 CastManager 的编辑弹窗是同一套模型，区别只在成员来源：
 * 这里用「刚导入的这批图」，不再从资源库里挑。
 * 取消 = 图片照常留在资源库，只是不进分组。
 */
export function GroupAssignDialog({
  assets,
  onClose,
  onDone,
}: {
  assets: InputAsset[];
  onClose(): void;
  onDone(): void;
}) {
  const [groups, setGroups] = useState<CastGroupBrief[]>([]);
  const [revision, setRevision] = useState<number | null>(null);
  const [target, setTarget] = useState("");
  const [newLabel, setNewLabel] = useState("");
  const [role, setRole] = useState<CastRole>("face");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const load = useCallback(
    () =>
      request<{ revision: number; groups: CastGroupBrief[] }>("cast?check=1")
        .then((value) => {
          setGroups(value.groups);
          setRevision(value.revision);
          // 没有已有分组时直接进「新建」，否则默认选中第一个
          setTarget((current) => current || value.groups[0]?.id || "__new");
        })
        .catch((e) => setError(e instanceof Error ? e.message : String(e))),
    [target],
  );
  useEffect(() => {
    void load();
    // 只在挂载时取一次；target 变化不再重复请求
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const creating = target === "__new";

  async function submit() {
    if (revision === null) return;
    setBusy(true);
    setError("");
    try {
      let groupId = target;
      let nextRevision = revision;
      if (creating) {
        const label = newLabel.trim();
        if (!label) throw Error("请填写新分组名称");
        const created = await request<{ revision: number; group: { id: string } }>("cast", {
          action: "save",
          revision,
          label,
          members: [],
        });
        groupId = created.group.id;
        nextRevision = created.revision;
      }
      if (!groupId) throw Error("请选择一个分组，或新建一个");
      await request("cast", {
        action: "add",
        name: groupId,
        role,
        asset_ids: assets.map((asset) => asset.id),
        revision: nextRevision,
      });
      onDone();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div
      className="q2-cast-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="加入分组"
      onClick={(e) => {
        if (e.target === e.currentTarget && !busy) onClose();
      }}
    >
      <div className="q2-cast-modal" style={{ width: "min(560px,100%)" }}>
        <header>
          <h3>已导入 {assets.length} 张图片</h3>
          <div className="q2-import-toolbar">
            <button type="button" disabled={busy} onClick={onClose}>
              <X />
              跳过
            </button>
            <button
              type="button"
              className="q2-primary"
              disabled={busy || revision === null || (creating && !newLabel.trim())}
              onClick={() => void submit()}
            >
              <Check />
              加入分组
            </button>
          </div>
        </header>

        <div className="q2-cast-body">
          <p className="q2-muted" style={{ margin: 0, fontSize: ".85em" }}>
            也可以跳过：图片仍会留在资源库，之后随时能在分组里补进来。
          </p>

          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
            {assets.slice(0, 8).map((asset) => (
              <img
                key={asset.id}
                src={imageURL(asset.id)}
                alt={asset.name}
                title={asset.name}
                style={{
                  width: 56,
                  height: 56,
                  objectFit: "cover",
                  borderRadius: 5,
                  background: "var(--q-surface)",
                }}
              />
            ))}
          </div>

          {error && (
            <p className="q2-effect-error" role="alert">
              {error}
            </p>
          )}

          <label>
            加入哪个分组
            <select
              value={target}
              disabled={busy}
              onChange={(e) => setTarget(e.target.value)}
            >
              {groups.length === 0 && <option value="__new">＋ 新建分组</option>}
              {groups.map((group) => (
                <option key={group.id} value={group.id}>
                  {group.label}（{group.members.length} 张）
                </option>
              ))}
              {groups.length > 0 && <option value="__new">＋ 新建分组…</option>}
            </select>
          </label>

          {creating && (
            <label>
              新分组名称
              <input
                autoFocus
                value={newLabel}
                maxLength={40}
                placeholder="例如 德妮"
                disabled={busy}
                onChange={(e) => setNewLabel(e.target.value)}
              />
            </label>
          )}

          <label>
            这批图的角色
            <select
              value={role}
              disabled={busy}
              onChange={(e) => setRole(e.target.value as CastRole)}
            >
              {CAST_ROLES.map((r) => (
                <option key={r} value={r}>
                  {ROLE_LABEL[r]}
                </option>
              ))}
            </select>
          </label>
          <p className="q2-muted" style={{ margin: 0, fontSize: ".8em" }}>
            角色决定 AI 用哪句提示词。同一批图角色应一致；不一致就分两次导入。
          </p>
        </div>
      </div>
    </div>
  );
}
