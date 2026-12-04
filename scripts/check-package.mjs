import assert from "node:assert/strict";
import { runNpm } from "./npm-command.mjs";
import { readFileSync } from "node:fs";
const pkg = JSON.parse(readFileSync("package.json", "utf8"));
const output = runNpm(
  ["pack", "--dry-run", "--ignore-scripts", "--json"],
  { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
);
// npm 10 can still run prepare with --ignore-scripts; extract its final JSON.
const result = output.match(/(\[\s*\{\s*"id"[\s\S]*\])\s*$/)?.[1];
assert(result, "npm pack did not return a package manifest");
const [pack] = JSON.parse(result);
const paths = pack.files.map((f) => f.path);
for (const file of [
  "lib/index.js",
  "lib/client.js",
  "lib/maintenance.js",
  "bin/qwen-studio-maintain.mjs",
  "scripts/prepare.mjs",
  "scripts/npm-command.mjs",
  "scripts/setup-image-python.py",
  "backend/score_image.py",
  "AGENTS.md",
  "locale/en.json", "locale/zh.json",
  "skills/studio-model-setup/SKILL.md", "skills/qwen-image-craft/SKILL.md", "skills/qwen-image-refs/SKILL.md", "skills/qwen-image-cast/SKILL.md", "skills/qwen-image-comic/SKILL.md", "skills/qwen-image-manage/SKILL.md",
  "backend/server.py",
  "backend/normalize_image.py",
  "backend/qwen_gateway.py",
  "backend/qwen_workflow.py",
  "backend/comfy_nodes/dsh_qwen/__init__.py",
  "scripts/setup-local.sh",
  "skills/qwen-image/SKILL.md",
  "cordis.patch.yml",
  "LICENSE",
  "NOTICE",
  "README.md",
  "docs/SETUP.md",
]) {
  assert(paths.includes(file), `Missing required package file: ${file}`);
}
for (const path of paths) {
  assert(
    !/(^|\/)(node_modules|state|images|trash|models|__pycache__|venv|\.venv)(\/|$)/.test(
      path,
    ),
    `Runtime/private directory in package: ${path}`,
  );
  assert(
    !/\.(?:png|jpe?g|webp|safetensors|gguf|log|tgz|pyc)$/.test(path),
    `Unexpected data file in package: ${path}`,
  );
  assert(!/(^|\/)(?:film\.json|connection\.json|asset_library\.json|gateway-config\.json|\.env|credentials\.ya?ml)$|\.(?:mp4|webm|aiff|wav|pem|key)$/i.test(path), `Private runtime data: ${path}`);
  if (/\.(?:js|ts|py|md|json|sh|yml)$/.test(path)) {
    const text = readFileSync(path, "utf8");
    if (path.startsWith("lib/") && path.endsWith(".js")) {
      for(const match of text.matchAll(/(?:from\s*|import\s*\()\s*["'](\.\/[^"']+\.js)["']/g)) {
        assert(paths.includes("lib/"+match[1].slice(2)), `Missing bundle dependency ${path} -> ${match[1]}`);
      }
    }
    assert(
      !/\/Users\/|\/home\/charles|hf_[A-Za-z0-9]{20,}|gh[pousr]_[A-Za-z0-9]{20,}/.test(
        text,
      ),
      `Personal path or credential-like string: ${path}`,
    );
  }
}
// 仓库地址不写死：改过名的 fork 不该因为这个断言失败。
// 只要求存在一个 GitHub 仓库地址，具体指向以 package.json 为准。
assert(
  typeof pkg.repository?.url === "string" &&
    /^git\+https:\/\/github\.com\/[^/]+\/[^/]+\.git$/.test(pkg.repository.url),
  "repository.url should be a github git url",
);
assert(
  !pkg.dependencies?.["dsh-image-gen"],
  "Unexpected legacy runtime dependency",
);
assert(pack.unpackedSize < 5 * 1024 * 1024, "Package unexpectedly large");
console.log(
  `Package OK: ${pack.filename}; ${paths.length} files; ${pack.unpackedSize} bytes`,
);
