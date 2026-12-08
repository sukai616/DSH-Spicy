import { test, expect, vi } from "vitest";
import React from "react";
import { create, act } from "react-test-renderer";
import { ConversationPlan, parsePlan } from "../src/client/conversation-plan.js";

const PLAN = "a".repeat(32);
const view = (status: string, chosen: number | null = null) => ({
  plan_id: PLAN,
  title: "湖边小屋",
  status,
  chosen,
  confirmed_by: status === "confirmed" ? "card" : null,
  job_ids: [],
  options: [
    { option: 0, label: "方案A · 水彩", reason: "库里有水彩 LoRA", summary: ["LoRA：水彩 @0.8"], warnings: [], download: null },
    { option: 1, label: "方案B · 网上的 LoRA", reason: "更细腻", summary: ["需要先下载 LoRA：pro"], warnings: [], download: { name: "pro", url: "https://huggingface.co/a/b/resolve/main/w.safetensors" } },
  ],
});
const text = (node: any): string => (typeof node === "string" ? node : (node.children ?? []).map(text).join(""));

test("the plan card renders options and confirms the clicked one through the plugin route", async () => {
  expect(parsePlan({ type: "tool/result", seq: 3, data: { meta: { kind: "qwen-studio-plan", plan_id: PLAN, title: "t" } } })).toMatchObject({ planId: PLAN, seq: 3 });
  expect(parsePlan({ type: "tool/result", seq: 3, data: { meta: { kind: "qwen-studio-plan", plan_id: "bad" } } })).toBeUndefined();
  const posts: any[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init?: any) => {
      if (init?.method === "POST") {
        posts.push(JSON.parse(init.body));
        return new Response(JSON.stringify(view("confirmed", 0)));
      }
      return new Response(JSON.stringify(view("pending")));
    }),
  );
  let tree: any;
  try {
    await act(async () => {
      tree = create(<ConversationPlan node={{ data: { planId: PLAN, title: "湖边小屋", seq: 1 } }} />);
      await new Promise((r) => setTimeout(r, 0));
    });
    const all = text(tree.toJSON());
    expect(all).toContain("等你选择");
    expect(all).toContain("方案A · 水彩");
    expect(all).toContain("需要先从网上下载 LoRA「pro」");
    const buttons = tree.root.findAllByType("button");
    // The download option has no "在面板中调整" button.
    expect(buttons.filter((b: any) => text(b) === "在面板中调整")).toHaveLength(1);
    await act(async () => {
      await buttons.find((b: any) => text(b) === "用这个方案").props.onClick();
    });
    expect(posts).toEqual([{ id: PLAN, action: "confirm", option: 0 }]);
    const after = text(tree.toJSON());
    expect(after).toContain("已确认");
    expect(after).toContain("回复「开始」");
  } finally {
    await act(async () => tree?.unmount());
    vi.unstubAllGlobals();
  }
});
