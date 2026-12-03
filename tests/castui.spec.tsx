import { test, expect, vi } from "vitest";
import React from "react";
import { create, act } from "react-test-renderer";
import { CastManager } from "../src/client/cast-manager.js";
const flush = () => new Promise((r) => setTimeout(r, 190));
const A = "a".repeat(32);
const B = "b".repeat(32);
const BOOK = {
  schemaVersion: 1, revision: 6,
  groups: [{ id: "g1", label: "德妮", aliases: ["deni"],
    members: [
      { assetId: A, role: "face", rank: 1, tags: ["特写"] },
      { assetId: B, role: "body", rank: 1 },
    ],
    prompt: {}, loras: [], updatedAt: "x" }],
  issues: [],
};
const CATALOG = [
  { id: A, kind: "source", name: "face.png", bytes: 1, origin: "imported" },
  { id: B, kind: "source", name: "body.png", bytes: 1, origin: "imported" },
];
const flat = (n: any): string => {
  const out: string[] = [];
  const walk = (x: any) => {
    if (x == null) return;
    if (typeof x === "string") { out.push(x); return; }
    if (Array.isArray(x)) { x.forEach(walk); return; }
    if (typeof x === "object" && x.props) walk(x.children);
  };
  walk(n.children);
  return out.join("");
};
function setup() {
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    if (String(url).includes("/cast")) return { ok: true, json: async () => BOOK };
    return { ok: true, json: async () => ({ items: CATALOG, warnings: [] }) };
  }));
}
async function mount() {
  setup();
  let tree: any;
  await act(async () => {
    tree = create(<CastManager catalog={CATALOG as any} disabled={false} onChanged={() => {}} />);
    await flush();
  });
  return tree;
}
const clickText = async (tree: any, text: string) => {
  const btn = tree.root.findAllByType("button").find((n: any) => flat(n).includes(text));
  expect(btn, `找不到按钮：${text}`).toBeTruthy();
  await act(async () => { btn.props.onClick(); await flush(); });
};

test("新建分组 opens a modal dialog with backdrop", async () => {
  const tree = await mount();
  await clickText(tree, "新建分组");
  // 弹窗容器存在且是 dialog 角色
  const modal = tree.root.findAllByProps({ className: "q2-cast-modal" });
  expect(modal.length).toBe(1);
  const backdrop = tree.root.findAll((n: any) =>
    typeof n.type === "string" && n.props?.className === "q2-cast-backdrop"
  );
  expect(backdrop.length).toBe(1);
  expect(backdrop[0]!.props.role).toBe("dialog");
  expect(backdrop[0]!.props["aria-modal"]).toBe("true");
  expect(flat(tree.root)).toContain("保存");
});

test("取消 closes the modal", async () => {
  const tree = await mount();
  await clickText(tree, "新建分组");
  expect(tree.root.findAllByProps({ className: "q2-cast-modal" }).length).toBe(1);
  await clickText(tree, "取消");
  expect(tree.root.findAllByProps({ className: "q2-cast-modal" }).length).toBe(0);
});

test("编辑 opens the same modal pre-filled", async () => {
  const tree = await mount();
  const edit = tree.root.findAllByType("button").find((n: any) => n.props["aria-label"] === "编辑 德妮");
  await act(async () => { edit.props.onClick(); await flush(); });
  expect(tree.root.findAllByProps({ className: "q2-cast-modal" }).length).toBe(1);
  const text = flat(tree.root);
  expect(text).toContain("编辑分组");
  expect(text).toContain("德妮");
  // 角色与标签都是下拉，不是自由输入
  const selects = tree.root.findAllByType("select");
  const labels = selects.map((s: any) => s.props["aria-label"]).filter(Boolean);
  expect(labels).toContain("角色");
  expect(labels).toContain("选择标签");
});

test("tag picker is a select offering existing tags plus a new-tag entry", async () => {
  const tree = await mount();
  const edit = tree.root.findAllByType("button").find((n: any) => n.props["aria-label"] === "编辑 德妮");
  await act(async () => { edit.props.onClick(); await flush(); });
  const selects = tree.root.findAllByType("select")
    .filter((s: any) => s.props["aria-label"] === "选择标签");
  expect(selects.length).toBeGreaterThan(0);
  // 已有标签「特写」应出现在下拉里（作为可选项给没打这个标签的成员）
  const optionText = selects.flatMap((s: any) =>
    s.findAllByType("option").map((o: any) => flat(o))
  ).join("|");
  expect(optionText).toContain("特写");
  expect(optionText).toContain("新建标签");
});

test("choosing an existing tag from the dropdown adds it", async () => {
  const tree = await mount();
  const edit = tree.root.findAllByType("button").find((n: any) => n.props["aria-label"] === "编辑 德妮");
  await act(async () => { edit.props.onClick(); await flush(); });
  // body 成员没有标签，给它选「特写」
  const selects = tree.root.findAllByType("select")
    .filter((s: any) => s.props["aria-label"] === "选择标签");
  const target = selects[selects.length - 1]!;
  await act(async () => {
    target.props.onChange({ target: { value: "特写" } });
    await flush();
  });
  // 已选中区域出现该标签的移除按钮
  const removeBtns = tree.root.findAllByType("button")
    .filter((n: any) => String(n.props["aria-label"] ?? "").startsWith("移除标签 特写"));
  expect(removeBtns.length).toBe(2);
});

test("resource picker is a thumbnail grid, not a plain list", async () => {
  const tree = await mount();
  await clickText(tree, "新建分组");
  const grid = tree.root.findAll((n: any) =>
    typeof n.type === "string" && n.props?.className === "q2-cast-picker"
  );
  expect(grid.length).toBe(1);
  // 每个候选是一张带缩略图的格子
  const cells = tree.root.findAll((n: any) =>
    typeof n.type === "string" && n.props?.className === "q2-cast-pick"
  );
  expect(cells.length).toBe(CATALOG.length);
  expect(cells[0]!.findAllByType("img").length).toBe(1);
  // 已选格子有勾选标记
  await act(async () => { cells[0]!.props.onClick(); await flush(); });
  const marks = tree.root.findAll((n: any) =>
    typeof n.type === "string" && n.props?.className === "q2-cast-mark"
  );
  expect(marks.length).toBe(1);
});

test("the tag control stays collapsed as a small plus until used", async () => {
  const tree = await mount();
  const edit = tree.root.findAllByType("button").find((n: any) => n.props["aria-label"] === "编辑 德妮");
  await act(async () => { edit.props.onClick(); await flush(); });
  const tagSelects = tree.root.findAllByType("select")
    .filter((s: any) => s.props["aria-label"] === "选择标签");
  expect(tagSelects.length).toBeGreaterThan(0);
  // 收起态：默认项是「＋」
  for (const sel of tagSelects) expect(sel.props.value).toBe("");
  expect(flat(tagSelects[0]!)).toContain("＋");
});

test("groups start collapsed and expand on demand", async () => {
  const tree = await mount();
  const card = () => tree.root.findAll((n: any) =>
    typeof n.type === "string" && n.props?.className === "q2-cast-card"
  )[0]!;
  // 默认收起：无内容区，只有预览条
  expect(card().props["data-open"]).toBe(false);
  expect(tree.root.findAll((n: any) =>
    typeof n.type === "string" && n.props?.className === "q2-cast-bodywrap"
  ).length).toBe(0);
  const preview = tree.root.findAll((n: any) =>
    typeof n.type === "string" && n.props?.className === "q2-cast-preview"
  );
  expect(preview.length).toBe(1);
  expect(preview[0]!.findAllByType("img").length).toBe(2);

  // 展开
  const toggle = tree.root.findAllByType("button")
    .find((n: any) => n.props["aria-label"] === "展开 德妮");
  expect(toggle!.props["aria-expanded"]).toBe(false);
  await act(async () => { toggle!.props.onClick(); await flush(); });

  expect(card().props["data-open"]).toBe(true);
  expect(tree.root.findAll((n: any) =>
    typeof n.type === "string" && n.props?.className === "q2-cast-bodywrap"
  ).length).toBe(1);
  expect(tree.root.findAll((n: any) =>
    typeof n.type === "string" && n.props?.className === "q2-cast-preview"
  ).length).toBe(0);

  // 再收起
  const close = tree.root.findAllByType("button")
    .find((n: any) => n.props["aria-label"] === "收起 德妮");
  await act(async () => { close!.props.onClick(); await flush(); });
  expect(card().props["data-open"]).toBe(false);
});

test("the dialog exposes per-role prompt templates and keeps them on save", async () => {
  const posts: any[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: any) => {
    if (String(url).includes("/cast")) {
      if (init?.method === "POST") {
        posts.push(JSON.parse(init.body));
        return { ok: true, json: async () => ({ revision: 7, group: {} }) };
      }
      return { ok: true, json: async () => BOOK };
    }
    return { ok: true, json: async () => ({ items: CATALOG, warnings: [] }) };
  }));
  let tree: any;
  await act(async () => { tree = create(<CastManager catalog={CATALOG as any} disabled={false} onChanged={() => {}} />); await flush(); });
  const edit = tree.root.findAllByType("button").find((n: any) => n.props["aria-label"] === "编辑 德妮");
  await act(async () => { edit.props.onClick(); await flush(); });

  // 6 个 role 各一个模板 textarea
  const textareas = tree.root.findAllByType("textarea");
  expect(textareas.length).toBeGreaterThanOrEqual(6);

  // 填一个 face 模板
  const faceField = textareas.find((t: any) =>
    String(t.parent?.props?.children?.[0] ?? "").includes("脸/身份"),
  );
  expect(faceField).toBeTruthy();
  await act(async () => {
    faceField!.props.onChange({ target: { value: "Keep {{face}} exactly, no drift." } });
    await flush();
  });

  const save = tree.root.findAllByType("button").find((n: any) => n.props["className"] === "q2-primary");
  await act(async () => { save!.props.onClick(); await flush(); });
  expect(posts.length).toBe(1);
  expect(posts[0].prompt.face).toBe("Keep {{face}} exactly, no drift.");
  // 未填的角色不出现，交给后端默认句式
  expect(posts[0].prompt.body).toBeUndefined();
});
