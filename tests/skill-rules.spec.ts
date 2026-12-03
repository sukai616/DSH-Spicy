import { describe, expect, test } from "vitest";
import { bundledSkill } from "../src/skill.js";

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
  "read-images": { skill: "qwen-image", tokens: ["private Bot", "read_image", "qwen-image-refs", "不需要你自己推理"] },
  "import-flow": { skill: "qwen-image", tokens: ["qwen_image_import", "reference_edit.supported", "qwen-image-refs"] },
  "cast-template-boundary": { skill: "qwen-image", tokens: ["{{face}}", "extra=", "qwen-image-cast"] },
};

/** 分格叙事的硬规则：标记在 comic 技能里，核心技能只保留一句指向。 */
const comicRules: Record<string, string[]> = {
  "comic-panel-unit": ["qwen_generate_image", "qwen_image_batch", "整页", "任务 ID"],
  "comic-default-route": ["cast=", "未验证", "前 2 格", "链式", "character-sheet-qwen21-edit"],
  "comic-estimate-first": ["估", "6 格"],
  "comic-lock-before-draw": ["审批", "分镜表", "重绘"],
  "comic-action-column": ["看得见", "后期叠加"],
  "comic-baseline-repeat": ["没有记忆", "逐字", "流派词"],
  "comic-layout-external": ["外部工具", "agent-comic-kit"],
};
const detail: Record<string, string[]> = {
  "qwen-image-refs": ["private Bot", "localMfluxDirectory", "无法观察时的正确处置", "qwen_image_import(url="],
  "qwen-image-cast": ["{{face}}", "ROLE_TEMPLATE", "resolve", "where"],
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
    for (const name of ["qwen-image", "qwen-image-refs", "qwen-image-cast", "qwen-image-craft", "qwen-image-comic", "studio-creation", "studio-model-setup"]) {
      const { content } = bundledSkill(name);
      expect(content, name).not.toContain("/tmp/qwen-refs");
      expect(content, name).not.toContain("复制到 `/tmp`");
      expect(content, name).not.toContain("~/.dsh/qwen-studio/assets/images/<assetId>");
      expect(content, name).not.toContain("让用户在「图像 → 创作 → 高级设置」选文件");
    }
  });

  test("the refs skill triggers on access errors, not only on editing tasks", () => {
    const skill = bundledSkill("qwen-image-refs");
    // read_image 报私有 Bot / 无法访问时，以及只为核对素材是什么时，都必须命中这个技能。
    // 只写"按图改图/保脸/换装"会让 Agent 在准备素材时绕过它，然后从零推理访问报错。
    expect(skill.whenToUse).toContain("看懂");
    expect(skill.whenToUse).toContain("cannot reach its files");
    expect(skill.whenToUse).toContain("分组");
  });

  test("the on-demand skills say when to load them", () => {
    for (const name of ["qwen-image-refs", "qwen-image-cast", "qwen-image-craft", "qwen-image-comic"]) {
      const skill = bundledSkill(name);
      expect(skill.whenToUse.length, name).toBeGreaterThan(30);
      expect(skill.content, name).toContain("qwen-image");
    }
  });
});
