import { useState } from "react";
import type { Resource } from "../resources.js";
import { imageURL } from "./api.js";
export function ResourcePicker({
  resources,
  kind,
  label,
  selected,
  onChoose,
  disabled = false,
}: {
  resources: Resource[];
  kind: "lora" | "source" | "control" | "mask";
  label: string;
  selected: string[];
  onChoose(resource: Resource): void;
  disabled?: boolean;
}) {
  const [query, setQuery] = useState(""),
    [open, setOpen] = useState(false);
  // 按 kind 精确匹配：原来非 lora 走 r.kind !== "lora"，会让参考图选择器
  // 同时列出控制图和蒙版，选中后类型对不上。
  const items = resources.filter(
    (r) =>
      r.kind === kind &&
      [r.name, r.meta?.description ?? "", ...(r.meta?.use_cases ?? [])]
        .join(" ")
        .toLowerCase()
        .includes(query.toLowerCase()),
  );
  const origin = {
    imported: "已导入",
    default: "默认文件夹",
    custom: "自定义文件夹",
    gallery: "图库作品",
  };
  return (
    <details
      className="q2-resource-picker"
      open={open}
      onToggle={(e) => setOpen(e.currentTarget.open)}
    >
      <summary>{label} · 从资源库选择</summary>
      {open && (
        <>
          <input
            aria-label={`搜索${label}`}
            placeholder={kind === "lora" ? "搜索名称或用途" : "搜索文件名称"}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <div className="q2-resource-list" aria-label={`${label}可选资源`}>
            {items.map((r) => (
              <button
                type="button"
                disabled={disabled}
                aria-pressed={selected.includes(r.path ?? r.id)}
                key={r.id}
                onClick={() => onChoose(r)}
              >
                {r.kind !== "lora" && (
                  <img src={imageURL(r.id)} alt="" loading="lazy" />
                )}
                <span title={r.meta?.notes ?? ""}>
                  <strong>{r.name}</strong>
                  {r.kind === "lora" && (
                    <small>
                      {r.meta?.description ?? "暂无用途说明"}
                      {r.meta?.default_scale !== undefined ? ` · 推荐 ${r.meta.default_scale}` : ""}
                      {r.meta?.trigger_words?.length ? ` · 触发词 ${r.meta.trigger_words.join(" / ")}` : ""}
                    </small>
                  )}
                  <small>
                    {origin[r.origin]} · {(r.bytes / 1024 / 1024).toFixed(1)} MB
                  </small>
                </span>
                <span>
                  {selected.includes(r.path ?? r.id) ? "已选" : "选择"}
                </span>
              </button>
            ))}
            {!items.length && (
              <p className="q2-muted">没有可用资源。可导入文件后刷新。</p>
            )}
          </div>
        </>
      )}
    </details>
  );
}
