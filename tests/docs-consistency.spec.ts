import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import { generationParameters } from "../src/generation-parameters.js";
import { generationPayload } from "../src/generation-request.js";
import { bundledSkill } from "../src/skill.js";

/**
 * 文档与代码的一致性检查。
 * 这个分叉反复出现“文档写的和代码实际不符”（本机多图、负向词、默认值、更新源……），
 * 这里把能机械判断的部分固定下来，改了代码或文档而忘记同步时测试会直接失败。
 */
const root = fileURLToPath(new URL("..", import.meta.url));
const read = (path: string) => readFileSync(join(root, path), "utf8");
const list = (dir: string) => readdirSync(join(root, dir)).filter((n) => n.endsWith(".md")).map((n) => `${dir}/${n}`);

const skillNames = ["qwen-image", "qwen-image-refs", "qwen-image-cast", "qwen-image-craft", "qwen-image-comic", "qwen-image-manage", "studio-model-setup"];
const skillFiles = skillNames.map((n) => `skills/${n}/SKILL.md`);
const docFiles = [
  "README.md", "README.en.md", "AGENTS.md", "FORK.md",
  ...list("docs"), ...list("docs/recipes"), ...skillFiles,
];

const registeredTools = new Set<string>();
for (const file of readdirSync(join(root, "src")).filter((n) => n.endsWith(".ts")))
  for (const m of read(`src/${file}`).matchAll(/name:\s*"(qwen_[a-z_]+)"/g)) registeredTools.add(m[1]!);

describe("tools", () => {
  test("every tool named in docs and skills is actually registered", () => {
    expect(registeredTools.size).toBeGreaterThan(10);
    const unknown: string[] = [];
    for (const file of docFiles)
      for (const m of read(file).matchAll(/\bqwen_(?:generate_image|image_[a-z_]+)\b/g))
        if (!registeredTools.has(m[0])) unknown.push(`${file}: ${m[0]}`);
    expect(unknown).toEqual([]);
  });

  test("the documented tool count matches the registered tools", () => {
    expect(read("AGENTS.md")).toContain(`共注册 ${registeredTools.size} 个工具`);
    expect(read("docs/TOOLS.md")).toContain(`共注册 ${registeredTools.size} 个工具`);
    for (const name of registeredTools) expect(read("docs/TOOLS.md"), name).toContain(name);
  });
});

describe("defaults and limits", () => {
  test("documented defaults equal the payload defaults", () => {
    const payload = generationPayload({ prompt: "x" }, "id");
    expect([payload.width, payload.height, payload.steps]).toEqual([896, 1216, 8]);
    for (const file of ["README.md", "AGENTS.md", "skills/qwen-image/SKILL.md"])
      expect(read(file), file).toContain("896×1216");
  });

  test("the documented batch and queue limit equals the code constant", () => {
    // batch-tool.ts 依赖宿主包，这里直接读源码里的常量。
    expect(read("src/batch-tool.ts")).toMatch(/export const MAX_JOBS = 100;/);
    expect(read("docs/TOOLS.md")).toContain("1–100");
    expect(read("skills/qwen-image-manage/SKILL.md")).toContain("1–100");
    expect(read("backend/server.py")).toContain("MAX_QUEUE = 100");
  });

  test("multi-image editing is described as supported locally, not remote-only", () => {
    expect(JSON.stringify(generationParameters.source_image_ids)).not.toMatch(/remote[^.";]{0,40}only/i);
    expect(read("src/tools.ts")).not.toMatch(/source_image_ids \(remote Qwen 2\.1 gateway only\)/);
    expect(read("docs/TOOLS.md")).not.toContain("多图仅远程");
  });

  test("image_mode=turbo is only ever recommended together with the remote gateway", () => {
    const offenders: string[] = [];
    for (const file of docFiles) {
      const text = read(file);
      for (const m of text.matchAll(/image_mode\s*=\s*["`]?turbo/g)) {
        const near = text.slice(Math.max(0, m.index! - 160), m.index! + 160);
        if (!/远程|remote/i.test(near)) offenders.push(`${file}: …${near.replace(/\s+/g, " ")}…`);
      }
    }
    expect(offenders).toEqual([]);
  });

  test("the local Turbo worker rejects what the docs say it rejects", () => {
    const server = read("backend/server.py");
    expect(server).toContain("本机 Turbo 权重不参与 CFG，不能传反向提示词");
    expect(server).toContain("本机 Turbo 权重固定 guidance=1");
    expect(read("src/worker.ts")).toContain("Turbo 仅支持远程 Qwen 网关");
  });
});

describe("links and provenance", () => {
  test("relative markdown links resolve", () => {
    const broken: string[] = [];
    for (const file of docFiles)
      for (const m of read(file).matchAll(/\]\(([^)\s]+)\)/g)) {
        const target = m[1]!;
        if (/^(?:[a-z]+:|#)/i.test(target)) continue;
        const path = resolve(root, dirname(file), decodeURIComponent(target.split("#")[0]!));
        if (!existsSync(path)) broken.push(`${file} -> ${target}`);
      }
    expect(broken).toEqual([]);
  });

  test("docs never send users to the upstream market or releases", () => {
    // 允许出现上游地址，但只能出现在“不要用它”的警告句里。
    const offenders: string[] = [];
    for (const file of docFiles)
      for (const line of read(file).split("\n"))
        if (/kingcharleslzy-ai\.github\.io|kingcharleslzy-ai\/DSH-Spicy\/releases/.test(line) && !/不要|不是|而非|do not|not /i.test(line))
          offenders.push(`${file}: ${line.slice(0, 120)}`);
    expect(offenders).toEqual([]);
  });

  test("the settings namespace matches the cordis id and the client lookup", () => {
    // dsh-settings 的 describe() 按 profile 条目 id 索引；三处必须同名，
    // 否则工具报「宿主设置尚未加载」（2026-11-24 改名时漏改过一次）。
    const patch = read("cordis.patch.yml");
    const id = patch.match(/- id: (qwen-[a-z-]+)\n\s+name: dsh-qwen-mlx-studio/)?.[1];
    expect(id, "cordis.patch.yml 应声明本插件的条目 id").toBeTruthy();

    const tools = read("src/connection-tools.ts");
    expect(tools).toContain(`export const SETTINGS_NS = "${id}"`);
    expect(tools).not.toMatch(/ns === "qwen-studio"/);

    const client = read("src/client/index.tsx");
    expect(client).toContain(`get("${id}")`);
    expect(client).not.toContain('get("qwen-studio")');
  });

  test("AGENTS.md does not point readers at files that ship only in the repo", () => {
    // AGENTS.md 的读者包括安装者；它引用的路径必须真能被他们打开。
    // docs/tests 是维护者手册，package.json 的 files 刻意不含它。
    const agents = read("AGENTS.md");
    const referenced = [...agents.matchAll(/docs\/[A-Za-z0-9/_.-]+\.md/g)].map((m) => m[0]);
    const shipped = ["docs/*.md", "docs/plans/*.md", "docs/recipes/*.md"];
    const covered = (path: string) =>
      shipped.some((pattern) => {
        if (pattern === "docs/*.md") return /^docs\/[^/]+\.md$/.test(path);
        const dir = pattern.slice(0, pattern.lastIndexOf("/"));
        return path.startsWith(dir + "/");
      });
    for (const path of referenced)
      expect(covered(path), `AGENTS.md 引用了不随包分发的 ${path}`).toBe(true);
  });

  test("the updater, market scripts and package metadata point at the same repository", () => {
    const repo = JSON.parse(read("package.json")).repository.url as string;
    expect(repo).toBe("git+https://github.com/sukai616/DSH-Spicy.git");
    expect(read("src/updates.ts")).toContain('REPO = "sukai616/DSH-Spicy"');
    expect(read("scripts/build-market.mjs")).toContain("sukai616/DSH-Spicy");
    expect(read(".github/workflows/release.yml")).toContain("dsh-qwen-mlx-studio-*.tgz");
  });

  test("docs inherited from upstream say they were not re-tested in this fork", () => {
    for (const file of ["docs/REMOTE.md", "docs/WINDOWS-LOCAL.md", "docs/VERIFICATION.md"])
      expect(read(file), file).toContain("本分叉");
  });

  test("maintainer-only notes live in AGENTS.md, not in the agent-facing skills", () => {
    expect(read("AGENTS.md")).toContain("技能维护约定");
    expect(read("docs/recipes/workflow-routing-v1.md")).toContain("## 降级链路");
  });

  test("a new changelog section exists for the current version", () => {
    const version = JSON.parse(read("package.json")).version;
    expect(read("CHANGELOG.md")).toMatch(new RegExp(`^## ${version.replaceAll(".", "\\.")} `, "m"));
  });
});

describe("skills stay short and free of experiment logs", () => {
  test("all skills parse and are registered", () => {
    for (const name of skillNames) expect(bundledSkill(name).name).toBe(name);
    for (const name of skillNames.filter((n) => n.startsWith("qwen-image-"))) {
      expect(read("src/index.ts")).toContain(`"${name}"`);
      expect(read("package.json")).toContain(`skills/${name}/**/*.md`);
      expect(read("scripts/check-package.mjs")).toContain(`skills/${name}/SKILL.md`);
    }
  });

  test("the documented skill count matches the registered skills", () => {
    const numeral = "零一二三四五六七八九十"[skillNames.length]!;
    expect(read("AGENTS.md")).toContain(`注册${numeral}个技能`);
    expect(read("docs/SETUP.md")).toContain(`${numeral}个技能`);
    for (const name of skillNames) expect(read("AGENTS.md"), name).toContain(`\`${name}\``);
    for (const name of skillNames.filter((n) => n.startsWith("qwen-image-"))) expect(read("README.md"), name).toContain(`skills/${name}/SKILL.md`);
  });

  test("length budgets keep the injected skill text small", () => {
    // 技能正文会整篇注入上下文；实验数据放进 docs/，不要让它重新长回去。
    expect(bundledSkill("qwen-image").content.length).toBeLessThan(18000);
    expect(bundledSkill("qwen-image-craft").content.length).toBeLessThan(12000);
    expect(bundledSkill("qwen-image-refs").content.length).toBeLessThan(6000);
    expect(bundledSkill("qwen-image-cast").content.length).toBeLessThan(6000);
    // 分格叙事手册按方案要求控制在 6000 字符以内
    expect(bundledSkill("qwen-image-comic").content.length).toBeLessThan(6000);
    expect(bundledSkill("qwen-image-manage").content.length).toBeLessThan(6000);
    expect(bundledSkill("studio-model-setup").content.length).toBeLessThan(12000);
  });

  test("skills carry rules, not dated experiment notes or personal paths", () => {
    for (const file of skillFiles) {
      const text = read(file);
      expect(text, file).not.toMatch(/\/Users\/|Documents\/deepseek-harness/);
      expect(text, file).not.toMatch(/个人知识库|SOP §/);
      expect(text, `${file}: 技能正文不留 YYYY-MM-DD 实验日期，放进 docs/`).not.toMatch(/\b20\d\d-\d\d-\d\d\b/);
    }
  });

  test("the core skill points to the on-demand skills instead of embedding their details", () => {
    const core = read("skills/qwen-image/SKILL.md");
    for (const name of ["qwen-image-craft", "qwen-image-refs", "qwen-image-cast"]) expect(core).toContain(name);
    expect(core).not.toContain("### 角色（预设闭集）");
    expect(core).not.toContain("## 身形与比例提示词");
    expect(read("skills/qwen-image-craft/SKILL.md")).toContain("## 身形与比例提示词");
  });
});
