import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import { ROLE_ORDER } from "../src/cast-shared.js";
import { bundledSkill } from "../src/skill.js";

const root = fileURLToPath(new URL("..", import.meta.url));
const read = (path: string) => readFileSync(join(root, path), "utf8");

/** 从 src/index.ts 动态解析全部已注册技能，避免新增子技能时测试漏检。 */
function registeredSkillNames(): string[] {
  const index = read("src/index.ts");
  const match = index.match(/for \(const name of \[([^\]]+)\]/);
  if (!match) throw Error("未在 src/index.ts 找到技能注册列表");
  return [...match[1]!.matchAll(/"([a-z0-9-]+)"/g)].map((m) => m[1]!);
}

const ALL_SKILLS = registeredSkillNames();
const ON_DEMAND_IMAGE_SKILLS = ALL_SKILLS.filter((n) => n.startsWith("qwen-image-"));

/**
 * 技能里的“硬规则”用 `<!-- rule: id -->` 标记，这里检查：
 *  1. 标记还在（规则没被误删）；
 *  2. 规则依赖的机器可核对的词还在（探测地址、工具名、报错特征等）。
 * 不再锁整句中文措辞，这样技能可以自由改写、压缩，只要规则本身还在。
 */
const rules: Record<string, { skill: string; tokens: string[] }> = {
  "quick-verify": { skill: "qwen-image", tokens: ["896×1216"] },
  "tool-presence": { skill: "qwen-image", tokens: ["会话创建时固定", "api/qwen-studio/state", "需新建会话", "降级链路"] },
  "no-silent-reroute": { skill: "qwen-image", tokens: ["不要**静默**改跑脚本", "image_mode"] },
  "pose-text-matches-skeleton": { skill: "qwen-image", tokens: ["<image1>", "骨架"] },
  "read-images": { skill: "qwen-image", tokens: ["private Bot", "read_image", "qwen_image_inspect", "danger-full-access", "qwen-image-refs", "does not declare image input", "不要自行断言"] },
  "import-flow": { skill: "qwen-image", tokens: ["qwen_image_import", "reference_edit.supported", "qwen-image-refs"] },
  // 单图走单数参数；2–8 只约束复数参数，别让"凑不够 2 张"变成放弃参考
  "single-vs-multi-reference": { skill: "qwen-image", tokens: ["source_image_id`（单数", "source_image_ids`（复数", "不是参考图的门槛"] },
  "cast-template-boundary": { skill: "qwen-image", tokens: ["{{face}}", "extra=", "qwen-image-cast"] },
  // 外部共识的三条提示词规则：自然语言、禁质量咒语、否定改肯定
  "prompt-natural-language": { skill: "qwen-image", tokens: ["自然语言", "主体", "视觉导演"] },
  "prompt-no-quality-magic": { skill: "qwen-image", tokens: ["masterpiece", "8k", "干扰"] },
  "prompt-positive-phrasing": { skill: "qwen-image", tokens: ["plain unmarked white wall", "肯定式", "负向词"] },
  "prompt-one-change-per-image": { skill: "qwen-image", tokens: ["只改一个变量", "固定块", "三段式"] },
  // 高级设置先出方案、由用户确认；agent 不能自己确认
  "plan-confirm": { skill: "qwen-image", tokens: ["qwen_image_plan", "plan_id", "不能自己确认方案", "agentConfirm", "from_panel"] },
};

/** 分格叙事的硬规则：标记在 comic 技能里，核心技能只保留一句指向。 */
const comicRules: Record<string, string[]> = {
  "comic-panel-unit": ["qwen_generate_image", "qwen_image_batch", "整页", "任务 ID"],
  "comic-default-route": ["cast=", "固定种子", "前 2 格", "链式", "character-sheet-qwen21-edit"],
  "comic-estimate-first": ["估", "6 格"],
  "comic-lock-before-draw": ["审批", "用户的动作", "分镜表", "重绘"],
  "comic-action-column": ["看得见", "后期叠加"],
  "comic-baseline-repeat": ["没有记忆", "逐字", "流派词"],
  "comic-layout-external": ["外部工具", "agent-comic-kit", "未验证"],
};
const detail: Record<string, string[]> = {
  "qwen-image-refs": [
    "private Bot", "localMfluxDirectory", "danger-full-access", "images/<任务ID>/image.png",
    "用户的动作", "无法观察时的正确处置", "qwen_image_import(url=",
    "crop", "max_side", "1MP", "排除式措辞", "两趟", "Remove the",
  ],
  "qwen-image-cast": ["{{face}}", "ROLE_TEMPLATE", "resolve", "where"],
  "qwen-image-manage": ["qwen_image_presets", "qwen_image_batch", "qwen_image_gallery", "qwen_image_score", "reference_edit.supported", "qwen_image_import_many"],
};

describe("hard rules survive rewording", () => {
  for (const [id, rule] of Object.entries(rules))
    test(`rule ${id}`, () => {
      const { content } = bundledSkill(rule.skill);
      const marker = `<!-- rule: ${id} -->`;
      expect(content.split(marker).length - 1, `${id} 标记应恰好出现一次`).toBe(1);
      for (const token of rule.tokens) expect(content, `${id} 缺少 ${token}`).toContain(token);
    });

  for (const [id, tokens] of Object.entries(comicRules))
    test(`comic rule ${id}`, () => {
      const { content } = bundledSkill("qwen-image-comic");
      const marker = `<!-- rule: ${id} -->`;
      expect(content.split(marker).length - 1, `${id} 标记应恰好出现一次`).toBe(1);
      for (const token of tokens) expect(content, `${id} 缺少 ${token}`).toContain(token);
    });

  for (const [name, tokens] of Object.entries(detail))
    test(`${name} keeps the details that moved out of the core skill`, () => {
      const { content } = bundledSkill(name);
      for (const token of tokens) expect(content, `${name} 缺少 ${token}`).toContain(token);
    });

  test("no skill sends the agent to a fixed machine path or the old manual-file flow", () => {
    for (const name of ALL_SKILLS) {
      const { content } = bundledSkill(name);
      expect(content, name).not.toContain("/tmp/qwen-refs");
      expect(content, name).not.toContain("复制到 `/tmp`");
      expect(content, name).not.toContain("~/.dsh/qwen-studio/assets/images/<assetId>");
      expect(content, name).not.toContain("让用户在「图像 → 创作 → 高级设置」选文件");
      expect(content, `${name}: 不应留旧版「先复制再读复制品」`).not.toContain("先复制再读复制品");
    }
  });

  test("the reference-image skill triggers on 'looking at an image', not only on editing actions", () => {
    const { whenToUse, description } = bundledSkill("qwen-image-refs");
    for (const word of ["看一张图", "确认", "检查", "对比", "描述图里有什么"]) expect(whenToUse, word).toContain(word);
    expect(description).toContain("看懂一张图");
  });

  test("the intent table states its prerequisites and defines the shared terms", () => {
    const core = bundledSkill("qwen-image").content;
    expect(core).toContain("不随插件分发");
    expect(core).toContain("主方案三件** = `mva@0.6 + vnccs@0.5 + consistency@0.5`");
    expect(core).toContain("去掉 `mva`");
    expect(core).toContain("包括 GPU 就在同一台电脑上的情况");
    expect(core).toContain("不要猜");
    expect(core).toContain("复制、裁剪、缩放图片");
  });

  test("ambiguous or internal wording stays out of the agent-facing skills", () => {
    for (const name of ALL_SKILLS) {
      const { content } = bundledSkill(name);
      // 部署技能里“已脱敏的状态”指隐去密钥，是正确用法；图像技能里的“脱敏”曾被误用来指“裁掉无关物件”。
      if (name !== "studio-model-setup") expect(content, `${name}: “脱敏”会被理解成匿名化`).not.toContain("脱敏");
      expect(content, `${name}: 内部函数名不该出现在技能里`).not.toContain("expandCastArgs");
      expect(content, `${name}: 维护者元信息不该进技能`).not.toContain("tests/skill-rules.spec.ts");
      expect(content, `${name}: 悬空的跨技能引用`).not.toContain("见上文姿势硬规则");
    }
    expect(bundledSkill("qwen-image-cast").content).toContain("`qwen-image` 的「姿势硬规则」");
    expect(bundledSkill("qwen-image-craft").content).toContain("`qwen-image` 的「姿势硬规则」");
  });

  test("scope statements keep the skills honest about what they cover", () => {
    expect(bundledSkill("qwen-image-craft").content).toContain("适用范围");
    expect(bundledSkill("qwen-image").content).toContain("画面描述用用户的语言");
    expect(bundledSkill("qwen-image").content).toContain("例外");
    const comic = bundledSkill("qwen-image-comic").whenToUse;
    for (const word of ["四格", "条漫", "分镜", "故事板"]) expect(comic, word).toContain(word);
  });

  test("the refs skill and tool schemas stay generic instead of hard-coding one material", () => {
    const { content } = bundledSkill("qwen-image-refs");
    // 规则要按「干扰类别」写，不能把某次素材的具体特征（平台名、手机、价签…）当通用做法
    for (const word of ["抖音", "douyin", "对镜自拍", "路人", "价签", "货架"])
      expect(content, `不应写死具体素材：${word}`).not.toContain(word);
    expect(read("src/workspace-tools.ts"), "工具 schema 不应写死平台名").not.toMatch(/douyin/i);
    // 示例必须用占位符，便于替换成任何素材
    expect(content).toContain("<要用的部位/属性>");
    expect(content).toContain("<element>");
  });

  test("the refs skill splits multi-change edits into two passes", () => {
    const { content } = bundledSkill("qwen-image-refs");
    // 两个改动塞一个 prompt 会让其中一个妥协；改文字尤其需要先删后加
    expect(content).toContain("两趟");
    expect(content).toContain("Remove the");
    expect(content).toContain("Add the exact");
    expect(content).toContain("什么时候不用");
  });

  test("all on-demand skills say when to load them", () => {
    for (const name of ON_DEMAND_IMAGE_SKILLS) {
      const skill = bundledSkill(name);
      expect(skill.whenToUse.length, name).toBeGreaterThan(30);
      expect(skill.content, name).toContain("qwen-image");
    }
  });

  test("the refs skill says to crop and downscale before writing the prompt", () => {
    const { content } = bundledSkill("qwen-image-refs");
    // 排除式措辞会把干扰拉回注意力；裁掉并压到约 1MP 才是正解
    expect(content).toContain("refs-crop-first");
    expect(content).toContain("crop");
    expect(content).toContain("max_side");
    expect(content).toContain("1MP");
    // 旧写法（把排除句当处理手段）必须消失：正文里可以引用它作反例，
    // 但不能留下"末尾统一加 No text, no letters..."这种指令式表格。
    expect(content).not.toContain("末尾统一加");
    expect(content).not.toContain("Clean photographic image. No text");
  });

  // 素材不合规曾被当成"看来不及就先出一张"的可选项，结果带界面叠加层的截图被直接提交生成。
  // 三道锁：refs 给硬门禁、qwen-image 的"快速验证"不许省预处理、cast 不能被当成豁免通道。
  test("the refs skill makes UI-overlay material a hard gate, not a suggestion", () => {
    const { content } = bundledSkill("qwen-image-refs");
    expect(content).toContain("refs-ui-screenshot-hard-gate");
    expect(content).toContain("硬门禁");
    // 必须写明"裁剪副本没有资源 ID，要重新 import 拿新 ID 才能继续"
    expect(content).toContain("qwen_image_import(path=副本");
    expect(content).toContain("没有资源 ID");
    // 禁止"先出一张看看"这种留口子写法
    expect(content).toContain("不允许");
  });

  test("quick verification does not license skipping material preprocessing", () => {
    const { content } = bundledSkill("qwen-image");
    // 「不省」清单里必须有素材预处理，否则"快速"会被读成"可省一切"
    expect(content).toContain("素材合规预处理");
    expect(content).toContain("qwen-image-refs");
    expect(content).toContain("重新导入拿新 ID");
  });

  test("cast is documented as not exempting the refs compliance gate", () => {
    const { content } = bundledSkill("qwen-image-cast");
    expect(content).toContain("cast-does-not-bypass-refs");
    expect(content).toContain("不豁免");
    // 必须给出"换掉不合规成员后改手拼"的可执行出路，而不是只说"不能用"
    expect(content).toContain("source_image_ids=[POSE_ID");
    expect(content).toContain("不能给素材做背书");
  });
});

describe("cross-skill consistency (prevent disconnects and contradictions)", () => {
  test("the core skill header lists every registered on-demand image skill", () => {
    const header = bundledSkill("qwen-image").content.split("\n").slice(0, 20).join("\n");
    for (const name of ON_DEMAND_IMAGE_SKILLS)
      expect(header, `qwen-image 顶部导航漏掉了子技能 ${name}`).toContain(`\`${name}\``);
  });

  test("every cross-skill section reference resolves to a real heading or bold rule in the target skill", () => {
    const broken: string[] = [];
    for (const name of ALL_SKILLS) {
      const { content } = bundledSkill(name);
      for (const m of content.matchAll(/`((?:qwen-image(?:-[a-z-]+)?)|studio-model-setup)`\s*的「([^」]+)」/g)) {
        const [, targetSkill, section] = m;
        const target = bundledSkill(targetSkill!).content;
        if (!target.includes(section!))
          broken.push(`${name} -> ${targetSkill}「${section}」`);
      }
    }
    expect(broken).toEqual([]);
  });

  test("no skill or recipe demonstrates spaced <image N> placeholders", () => {
    const offenders: string[] = [];
    for (const name of ALL_SKILLS) {
      const { content } = bundledSkill(name);
      if (/<image\s+\d+>/i.test(content)) offenders.push(`skills/${name}/SKILL.md`);
    }
    for (const doc of ["docs/recipes/workflow-routing-v1.md", "docs/recipes/garment-swap-v1.md"]) {
      if (/<image\s+\d+>/i.test(read(doc))) offenders.push(doc);
    }
    expect(offenders).toEqual([]);
  });

  test("cast role order matches ROLE_ORDER in code and skills", () => {
    const expected = ROLE_ORDER.join(" → ");
    expect(expected).toBe("pose → face → body → outfit → scene → style");
    expect(read("src/cast-tool.ts")).not.toContain("outfit → style → scene");
    expect(bundledSkill("qwen-image").content).toContain(expected);
    expect(bundledSkill("qwen-image-cast").content).toContain(expected);
  });

  test("qwen-image-refs introduces qwen_image_inspect right at the top", () => {
    const top = bundledSkill("qwen-image-refs").content.split("\n").slice(0, 25).join("\n");
    expect(top).toContain("qwen_image_inspect");
  });
});
