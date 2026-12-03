import { test, expect } from "vitest";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveConfig } from "../src/resolved-config.js";
import { listResources } from "../src/resources.js";
import {
  CAST_ROLES,
  mergePrompt,
  parseCastRef,
  castGroup,
  checkCastBook,
  expandCastArgs,
  findGroup,
  groupsUsing,
  mutateCastBook,
  readCastBook,
  resolveCast,
  slug,
} from "../src/cast.js";
import { ROLE_TEMPLATE } from "../src/cast-shared.js";

const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=",
  "base64",
);
const FACE = "1".repeat(32);
const FACE2 = "4".repeat(32);
const BODY = "2".repeat(32);
const POSE = "3".repeat(32);
const SCENE = "5".repeat(32);

async function fixture(
  kinds: Array<[string, string]> = [
    [FACE, "source"],
    [FACE2, "source"],
    [BODY, "source"],
    [POSE, "control"],
    [SCENE, "source"],
  ],
) {
  const dir = await mkdtemp(join(tmpdir(), "qwen-cast-")),
    config = resolveConfig({ localMfluxDirectory: dir });
  await mkdir(join(dir, "assets/loras"), { recursive: true });
  for (const [id, kind] of kinds) {
    const folder = join(dir, "assets/images", id);
    await mkdir(folder, { recursive: true });
    await writeFile(join(folder, "image.png"), png);
    await writeFile(
      join(folder, "asset.json"),
      JSON.stringify({ id, kind, name: `${kind}-${id.slice(0, 4)}.png` }),
    );
  }
  return { dir, config };
}

async function seed(dir: string, groups: unknown[]) {
  await mutateCastBook(dir, (book) => {
    book.groups = groups.map((group) => castGroup(group));
  });
  return readCastBook(dir);
}

/** 一个分组装多角色的素材 —— 这是用户要的核心模型。 */
const ONE_GROUP = {
  label: "德妮",
  aliases: ["deni"],
  members: [
    { assetId: FACE, role: "face", tags: ["左脸", "正面"] },
    { assetId: FACE2, role: "face", tags: ["侧脸"] },
    { assetId: BODY, role: "body" },
    { assetId: SCENE, role: "scene", tags: ["咖啡店"] },
  ],
};

test("one group holds faces, body and scene, bucketed by role", async () => {
  const { dir, config } = await fixture();
  try {
    const book = await seed(dir, [ONE_GROUP]);
    const catalog = (await listResources(config)).items;
    const plan = resolveCast(book, catalog, "德妮");
    // 默认每角色取 1 张：face 有 2 张只取第一张
    expect(plan.sourceImageIds).toEqual([FACE, BODY, SCENE]);
    expect(plan.buckets).toEqual([
      { role: "face", count: 2, used: 1 },
      { role: "body", count: 1, used: 1 },
      { role: "scene", count: 1, used: 1 },
    ]);
    expect(plan.warnings.join()).toContain("跳过 1 张");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("role decides which prompt sentence the image drives", async () => {
  const { dir, config } = await fixture();
  try {
    const book = await seed(dir, [ONE_GROUP]);
    const catalog = (await listResources(config)).items;
    const plan = resolveCast(book, catalog, "德妮");
    // 每个 role 用各自的默认句式，占位符换成真实编号
    expect(plan.promptPrefix).toContain("Face identity MUST match <image1> exactly");
    expect(plan.promptPrefix).toContain("copy <image2> proportions literally");
    expect(plan.promptPrefix).toContain("Background and lighting per <image3>");
    expect(plan.promptPrefix).not.toContain("{{");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("role order is fixed: pose first, then face, body, outfit, scene, style", async () => {
  const { dir, config } = await fixture();
  try {
    const book = await seed(dir, [
      {
        label: "全套",
        members: [
          { assetId: SCENE, role: "scene" },
          { assetId: BODY, role: "body" },
          { assetId: POSE, role: "pose" },
          { assetId: FACE, role: "face" },
        ],
      },
    ]);
    const catalog = (await listResources(config)).items;
    const plan = resolveCast(book, catalog, "全套");
    expect(plan.images.map((i) => i.role)).toEqual(["pose", "face", "body", "scene"]);
    expect(plan.images[0]!.ref).toBe("<image1>");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("per_role raises how many images a bucket contributes", async () => {
  const { dir, config } = await fixture();
  try {
    const book = await seed(dir, [ONE_GROUP]);
    const catalog = (await listResources(config)).items;
    const plan = resolveCast(book, catalog, "德妮", undefined, undefined, { perRole: 2 });
    expect(plan.sourceImageIds).toEqual([FACE, FACE2, BODY, SCENE]);
    expect(plan.refs.face).toBe("<image1>");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("tags filter members without touching the prompt", async () => {
  const { dir, config } = await fixture();
  try {
    const book = await seed(dir, [ONE_GROUP]);
    const catalog = (await listResources(config)).items;
    const plan = resolveCast(book, catalog, "德妮", undefined, undefined, {
      tags: ["侧脸"],
      perRole: 2,
    });
    // 只有带「侧脸」的那张脸入选；body/scene 无此标签被排除
    expect(plan.sourceImageIds).toEqual([FACE2]);
    expect(plan.promptPrefix).toContain("match <image1>");
    // 标签本身绝不进提示词
    expect(plan.promptPrefix).not.toContain("侧脸");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("roles filter limits which buckets participate", async () => {
  const { dir, config } = await fixture();
  try {
    const book = await seed(dir, [ONE_GROUP]);
    const catalog = (await listResources(config)).items;
    const plan = resolveCast(book, catalog, "德妮", undefined, undefined, {
      roles: ["face", "body"],
    });
    expect(plan.sourceImageIds).toEqual([FACE, BODY]);
    expect(plan.promptPrefix).not.toContain("Background");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a custom prompt sentence overrides the default for that role", async () => {
  const { dir, config } = await fixture();
  try {
    const book = await seed(dir, [
      {
        label: "德妮",
        members: [{ assetId: FACE, role: "face" }],
        prompt: { face: "Keep her exact face from {{face}}, no drift." },
      },
    ]);
    const catalog = (await listResources(config)).items;
    const plan = resolveCast(book, catalog, "德妮");
    expect(plan.promptPrefix).toBe("Keep her exact face from <image1>, no drift.");
    expect(plan.promptPrefix).not.toContain(ROLE_TEMPLATE.face.split(" —")[0]!);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("external pose goes first and drops the group's own pose", async () => {
  const { dir, config } = await fixture();
  try {
    const book = await seed(dir, [
      { label: "德妮", members: [{ assetId: FACE, role: "face" }, { assetId: BODY, role: "body" }] },
      { label: "跪姿", members: [{ assetId: POSE, role: "pose" }] },
    ]);
    const catalog = (await listResources(config)).items;
    const plan = resolveCast(book, catalog, "德妮", "跪姿");
    expect(plan.sourceImageIds).toEqual([POSE, FACE, BODY]);
    expect(plan.images[0]).toMatchObject({ ref: "<image1>", role: "pose" });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("extra merges another group's members into the main one", async () => {
  const { dir, config } = await fixture();
  try {
    const book = await seed(dir, [
      { label: "德妮", members: [{ assetId: FACE, role: "face" }] },
      { label: "德妮场景", members: [{ assetId: SCENE, role: "scene" }] },
    ]);
    const catalog = (await listResources(config)).items;
    const plan = resolveCast(book, catalog, "德妮", undefined, { extra0: "德妮场景" });
    expect(plan.sourceImageIds).toEqual([FACE, SCENE]);
    expect(plan.warnings.join()).toContain("额外并入了分组");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("expandCastArgs forces edit mode and keeps the user prompt", async () => {
  const { dir, config } = await fixture();
  try {
    const book = await seed(dir, [{ ...ONE_GROUP, size: "768x1376" }]);
    const catalog = (await listResources(config)).items;
    const { args } = expandCastArgs(
      { prompt: "她跪在浴室门口。脸要像 {{face}}。", cast: "deni" },
      book,
      catalog,
    );
    expect(args.reference_mode).toBe("edit");
    expect(args.source_image_ids).toEqual([FACE, BODY, SCENE]);
    expect(args.source_image_id).toBeUndefined();
    expect(args.prompt).toContain("match <image1> exactly");
    expect(args.prompt).toContain("脸要像 <image1>");
    expect(args.prompt).not.toContain("{{");
    expect([args.width, args.height]).toEqual([768, 1376]);
    expect(args.cast).toBeUndefined();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("expandCastArgs refuses a second image source and non-edit mode", async () => {
  const { dir, config } = await fixture();
  try {
    const book = await seed(dir, [ONE_GROUP]);
    const catalog = (await listResources(config)).items;
    expect(() =>
      expandCastArgs({ prompt: "x", cast: "德妮", source_image_id: FACE }, book, catalog),
    ).toThrow(/不要再传/);
    expect(() =>
      expandCastArgs({ prompt: "x", cast: "德妮", reference_mode: "variation" }, book, catalog),
    ).toThrow(/edit/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("single-member groups use source_image_id so the payload stays valid", async () => {
  const { dir, config } = await fixture();
  try {
    const book = await seed(dir, [
      { label: "只有脸", members: [{ assetId: FACE, role: "face" }] },
    ]);
    const catalog = (await listResources(config)).items;
    const { args } = expandCastArgs({ prompt: "portrait", cast: "只有脸" }, book, catalog);
    expect(args.source_image_id).toBe(FACE);
    expect(args.source_image_ids).toBeUndefined();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("stale asset references surface as errors instead of silently dropping images", async () => {
  const { dir, config } = await fixture();
  try {
    const book = await seed(dir, [
      {
        label: "德妮",
        members: [
          { assetId: FACE, role: "face" },
          { assetId: "f".repeat(32), role: "body" },
        ],
      },
    ]);
    const catalog = (await listResources(config)).items;
    expect(() => expandCastArgs({ prompt: "x", cast: "德妮" }, book, catalog)).toThrow(/已失效/);
    const health = checkCastBook(book, catalog);
    expect(health.issues.some((i) => i.level === "error")).toBe(true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("names and aliases resolve uniquely and ambiguity is rejected", async () => {
  const { dir } = await fixture();
  try {
    const book = await seed(dir, [{ label: "小林", aliases: ["Lin"] }, { label: "小琳" }]);
    expect("group" in findGroup(book, "lin")).toBe(true);
    const ambiguous = findGroup(book, "小");
    expect("candidates" in ambiguous && ambiguous.candidates?.length).toBe(2);
    expect(() => resolveCast(book, [], "小")).toThrow(/多个分组/);
    expect(() => resolveCast(book, [], "查无此人")).toThrow(/没有名为/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("the store rejects duplicate names, bad roles and stale revisions", async () => {
  const { dir } = await fixture();
  try {
    await seed(dir, [{ label: "小林", aliases: ["Lin"] }]);
    await expect(
      mutateCastBook(dir, (book) => {
        book.groups.push(castGroup({ label: "另一个", aliases: ["lin"] }));
      }),
    ).rejects.toThrow();
    await expect(
      mutateCastBook(dir, (book) => {
        book.groups[0]!.members.push({ assetId: FACE, role: "torso" as any, rank: 1 });
      }),
    ).rejects.toThrow(/role/);
    const before = await readCastBook(dir);
    await expect(
      mutateCastBook(dir, (book) => {
        if (book.revision !== before.revision - 1) throw Error("revision 不匹配");
      }),
    ).rejects.toThrow(/revision/);
    expect((await readCastBook(dir)).revision).toBe(before.revision);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("single-role groups are legal: no missing-role complaints", async () => {
  const { dir, config } = await fixture();
  try {
    const book = await seed(dir, [
      { label: "只有脸", members: [{ assetId: FACE, role: "face" }] },
      { label: "只有身材", members: [{ assetId: BODY, role: "body" }] },
      { label: "只有姿势", members: [{ assetId: POSE, role: "pose" }] },
      { label: "只有场景", members: [{ assetId: SCENE, role: "scene" }] },
      { label: "只有穿搭", members: [{ assetId: FACE, role: "outfit" }] },
      { label: "只有风格", members: [{ assetId: FACE, role: "style" }] },
      { label: "全套", members: [
        { assetId: FACE, role: "face" },
        { assetId: BODY, role: "body" },
        { assetId: SCENE, role: "scene" },
      ] },
    ]);
    const catalog = (await listResources(config)).items;
    const issues = checkCastBook(book, catalog).issues;
    // 没有任何「缺 face / 缺 body / 缺 pose」之类的提醒
    expect(issues.map((i) => i.message).join("|")).not.toMatch(/缺|锁不住|只能靠文字/);
    // 全套组零问题
    const full = book.groups.find((g) => g.label === "全套")!;
    expect(checkCastBook({ ...book, groups: [full] }, catalog).issues).toEqual([]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("checkCastBook still reports real errors, not missing roles", async () => {
  const { dir, config } = await fixture();
  try {
    const book = await seed(dir, [
      {
        label: "有死引用",
        members: [
          { assetId: FACE, role: "face" },
          { assetId: "f".repeat(32), role: "body" },
        ],
      },
      { label: "pose 用了 source", members: [{ assetId: BODY, role: "pose" }] },
    ]);
    // castGroup 在写入时就拒绝 >12 张，这里直接构造越界分组验证读时兜底
    const overflow = castGroup({ label: "超上限", members: [{ assetId: FACE, role: "face" }] });
    for (let i = 0; i < 13; i++)
      overflow.members.push({ assetId: String(i + 2).repeat(32), role: "face", rank: i + 2 });
    book.groups.push(overflow);

    const catalog = (await listResources(config)).items;
    const issues = checkCastBook(book, catalog).issues;
    expect(issues.some((i) => i.level === "error" && i.message.includes("已不在资源库"))).toBe(true);
    expect(issues.some((i) => i.message.includes("control"))).toBe(true);
    expect(issues.some((i) => i.message.includes("上限"))).toBe(true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("groupsUsing finds every group referencing an asset", async () => {
  const { dir, config } = await fixture();
  try {
    const book = await seed(dir, [
      { label: "德妮", members: [{ assetId: FACE, role: "face" }] },
      { label: "备用", members: [{ assetId: FACE, role: "face" }] },
    ]);
    const used = groupsUsing(book, FACE);
    expect(used.map((g) => g.id).sort()).toEqual(book.groups.map((g) => g.id).sort());
    expect(used[0]!.roles).toEqual(["face"]);
    // 同脸多组共用是合法用法（同一人不同身材/场景），不该报警
    const catalog = (await listResources(config)).items;
    expect(checkCastBook(book, catalog).issues).toEqual([]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("tags are normalized, deduped and capped", async () => {
  const group = castGroup({
    label: "德妮",
    members: [{ assetId: FACE, role: "face", tags: "左脸， 正面 ,左脸, 侧脸" }],
  });
  expect(group.members[0]!.tags).toEqual(["左脸", "正面", "侧脸"]);
  expect(() =>
    castGroup({
      label: "太多",
      members: [{ assetId: FACE, role: "face", tags: Array.from({ length: 20 }, (_, i) => `t${i}`) }],
    }),
  ).toThrow(/12/);
});

test("legacy slot field still loads as role", () => {
  const group = castGroup({
    label: "旧数据",
    members: [{ assetId: FACE, slot: "face" } as any],
  });
  expect(group.members[0]!.role).toBe("face");
});

test("slug keeps ascii names and falls back to a stable hash for Chinese", () => {
  expect(slug("Lin Xiao")).toBe("lin-xiao");
  const a = slug("小林");
  expect(a).toBe(slug("小林"));
  expect(a).toMatch(/^g[0-9a-z]{6}$/);
  expect(CAST_ROLES[0]).toBe("pose");
});

test("the same face may appear in several groups for different figures or scenes", async () => {
  const { dir, config } = await fixture();
  try {
    const book = await seed(dir, [
      // 同一个人的脸，分别配两套身材
      { label: "德妮-瘦", members: [
        { assetId: FACE, role: "face" },
        { assetId: BODY, role: "body" },
      ] },
      { label: "德妮-丰满", members: [
        { assetId: FACE, role: "face" },
        { assetId: FACE2, role: "body" },
      ] },
    ]);
    const catalog = (await listResources(config)).items;
    expect(checkCastBook(book, catalog).issues).toEqual([]);
    // 两者都能正常解析，各自取到自己的身材
    const a = resolveCast(book, catalog, "德妮-瘦");
    const b = resolveCast(book, catalog, "德妮-丰满");
    expect(a.sourceImageIds).toEqual([FACE, BODY]);
    expect(b.sourceImageIds).toEqual([FACE, FACE2]);
    expect(a.refs.face).toBe(b.refs.face);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("editing only banned keeps the role templates intact", () => {
  const current = {
    face: "Keep {{face}} exactly.",
    body: "Copy {{body}} proportions.",
    banned: ["eye contact"],
  };
  // UI 只提交 banned
  const merged = mergePrompt(current, { banned: ["soft rounded belly"] });
  expect(merged.face).toBe("Keep {{face}} exactly.");
  expect(merged.body).toBe("Copy {{body}} proportions.");
  expect(merged.banned).toEqual(["soft rounded belly"]);
});

test("an empty string resets a role template to the default sentence", () => {
  const merged = mergePrompt({ face: "custom", body: "keep" }, { face: "" });
  expect(merged.face).toBeUndefined();
  expect(merged.body).toBe("keep");
});

test("mergePrompt ignores non-object input instead of wiping templates", () => {
  const current = { face: "x" };
  expect(mergePrompt(current, undefined)).toEqual({ face: "x" });
  expect(mergePrompt(current, null)).toEqual({ face: "x" });
  expect(mergePrompt(current, "oops")).toEqual({ face: "x" });
});

test("resolve exposes kind and size so the agent can judge role fitness", async () => {
  const { dir, config } = await fixture();
  try {
    const book = await seed(dir, [
      { label: "德妮", members: [
        { assetId: FACE, role: "face" },
        { assetId: POSE, role: "pose" },
      ] },
    ]);
    const catalog = (await listResources(config)).items;
    const plan = resolveCast(book, catalog, "德妮");
    const pose = plan.images.find((i) => i.role === "pose")!;
    const face = plan.images.find((i) => i.role === "face")!;
    expect(pose.kind).toBe("control");
    expect(face.kind).toBe("source");
    // 尺寸来自 asset.json（测试夹具没写宽高时为 undefined，但不能是错的类型）
    expect(["number", "undefined"]).toContain(typeof face.width);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("check flags a control image used outside the pose role as a hint, not a block", async () => {
  const { dir, config } = await fixture();
  try {
    const book = await seed(dir, [
      { label: "混用", members: [{ assetId: POSE, role: "face" }] },
    ]);
    const catalog = (await listResources(config)).items;
    const issues = checkCastBook(book, catalog).issues;
    const hint = issues.find((i) => i.message.includes("control 图却用在 face"));
    expect(hint?.level).toBe("warning");
    // 写入本身不被阻止
    expect(book.groups[0]!.members[0]!.role).toBe("face");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("parseCastRef splits a group name and optional role list", () => {
  expect(parseCastRef("抖音2:face")).toEqual({ name: "抖音2", roles: new Set(["face"]) });
  expect(parseCastRef("抖音a:body|pose")).toEqual({
    name: "抖音a",
    roles: new Set(["body", "pose"]),
  });
  expect(parseCastRef("德妮")).toEqual({ name: "德妮", roles: null });
  // 拼错的 role 必须报错，不能静默退化成「不限定」
  expect(() => parseCastRef("德妮:torso")).toThrow(/未知的 role/);
});

test("a role-qualified reference lets two groups supply different roles", async () => {
  const { dir, config } = await fixture();
  try {
    // A 组：自己的脸 + 身材 + 姿势；B 组：另一张脸 + 另一套身材
    const book = await seed(dir, [
      {
        label: "A组",
        members: [
          { assetId: FACE, role: "face" },
          { assetId: BODY, role: "body" },
          { assetId: POSE, role: "pose" },
        ],
      },
      {
        label: "B组",
        members: [
          { assetId: FACE2, role: "face" },
          { assetId: SCENE, role: "body" },
        ],
      },
    ]);
    const catalog = (await listResources(config)).items;
    // 要 B 的脸 + A 的身材/姿势
    const plan = resolveCast(book, catalog, "B组:face", undefined, {
      extra0: "A组:body|pose",
    });
    expect(plan.sourceImageIds).toEqual([POSE, FACE2, BODY]);
    expect(plan.images.map((i) => i.role)).toEqual(["pose", "face", "body"]);
    expect(plan.warnings.join()).toContain("仅 body/pose");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("without a role qualifier the main group still wins each slot", async () => {
  const { dir, config } = await fixture();
  try {
    const book = await seed(dir, [
      { label: "A组", members: [{ assetId: FACE, role: "face" }, { assetId: BODY, role: "body" }] },
      { label: "B组", members: [{ assetId: FACE2, role: "face" }, { assetId: SCENE, role: "body" }] },
    ]);
    const catalog = (await listResources(config)).items;
    const plan = resolveCast(book, catalog, "A组", undefined, { extra0: "B组" });
    // 旧行为保持不变：主分组先占满每个 role
    expect(plan.sourceImageIds).toEqual([FACE, BODY]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
