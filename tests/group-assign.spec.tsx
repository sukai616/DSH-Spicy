import { test, expect, vi } from "vitest";
import React from "react";
import { create, act } from "react-test-renderer";
import { GroupAssignDialog } from "../src/client/group-assign.js";
const flush = () => new Promise((r) => setTimeout(r, 190));
const A = "a".repeat(32);
const B = "b".repeat(32);
const ASSETS = [
  { id: A, name: "a.png", kind: "source", bytes: 1 },
  { id: B, name: "b.png", kind: "source", bytes: 1 },
] as any;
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
function stub(groups: any[], posts: any[]) {
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: any) => {
    if (String(url).includes("/cast")) {
      if (init?.method === "POST") {
        const body = JSON.parse(init.body);
        posts.push(body);
        if (body.action === "save")
          return { ok: true, json: async () => ({ revision: 8, group: { id: "g-new" } }) };
        return { ok: true, json: async () => ({ revision: 9 }) };
      }
      return { ok: true, json: async () => ({ revision: 7, groups }) };
    }
    return { ok: true, json: async () => ({}) };
  }));
}
async function mount(groups: any[], posts: any[]) {
  stub(groups, posts);
  let tree: any;
  await act(async () => {
    tree = create(<GroupAssignDialog assets={ASSETS} onClose={() => {}} onDone={() => {}} />);
    await flush();
  });
  return tree;
}
const button = (tree: any, text: string) =>
  tree.root.findAllByType("button").find((n: any) => flat(n).includes(text));

test("lists existing groups and defaults to the first one", async () => {
  const posts: any[] = [];
  const tree = await mount([{ id: "g1", label: "德妮", members: [1, 2] }], posts);
  const select = tree.root.findAllByType("select")[0]!;
  expect(select.props.value).toBe("g1");
  expect(flat(select)).toContain("德妮");
});

test("with no groups it starts in new-group mode", async () => {
  const posts: any[] = [];
  const tree = await mount([], posts);
  const select = tree.root.findAllByType("select")[0]!;
  expect(select.props.value).toBe("__new");
  // 出现名称输入框
  const inputs = tree.root.findAllByType("input");
  expect(inputs.length).toBeGreaterThan(0);
});

test("assigns the imported assets to an existing group with the chosen role", async () => {
  const posts: any[] = [];
  const tree = await mount([{ id: "g1", label: "德妮", members: [] }], posts);
  // 角色改成 body
  const roleSelect = tree.root.findAllByType("select")[1]!;
  await act(async () => { roleSelect.props.onChange({ target: { value: "body" } }); await flush(); });
  await act(async () => { (button(tree, "加入分组") as any).props.onClick(); await flush(); });

  expect(posts).toHaveLength(1);
  expect(posts[0]).toMatchObject({
    action: "add",
    name: "g1",
    role: "body",
    asset_ids: [A, B],
  });
});

test("creates a new group then adds the assets to it", async () => {
  const posts: any[] = [];
  const tree = await mount([], posts);
  const nameInput = tree.root.findAllByType("input")[0]!;
  await act(async () => { nameInput.props.onChange({ target: { value: "新分组" } }); await flush(); });
  await act(async () => { (button(tree, "加入分组") as any).props.onClick(); await flush(); });

  expect(posts.map((p) => p.action)).toEqual(["save", "add"]);
  expect(posts[0]).toMatchObject({ action: "save", label: "新分组", members: [] });
  expect(posts[1]).toMatchObject({ action: "add", name: "g-new", asset_ids: [A, B] });
});

test("跳过 closes without writing anything", async () => {
  const posts: any[] = [];
  const closed = vi.fn();
  stub([{ id: "g1", label: "德妮", members: [] }], posts);
  let tree: any;
  await act(async () => {
    tree = create(<GroupAssignDialog assets={ASSETS} onClose={closed} onDone={() => {}} />);
    await flush();
  });
  await act(async () => { (button(tree, "跳过") as any).props.onClick(); await flush(); });
  expect(closed).toHaveBeenCalled();
  expect(posts).toHaveLength(0);
});
