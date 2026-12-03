# Fork: sukai616/DSH-Spicy

Personal fork of [kingcharleslzy-ai/DSH-Spicy](https://github.com/kingcharleslzy-ai/DSH-Spicy)
(`dsh-qwen-studio`), tuned for Apple Silicon local MLX inference (M3 / 24 GB).

Upstream stays the source of truth for features. This fork only carries the
changes listed below. When syncing from upstream, re-apply them afterwards.

## 1. Resolution ceiling 2048 → 4096

Upstream caps generation at 2048 per side. The model itself decodes up to
2560² on this machine, so the artificial cap was raised to 4096 and the real
limit is now determined by the device.

Touched: `src/generation-parameters.ts`, `src/presets.ts`, `src/remote.ts`,
`src/client/creation-draft.ts`, `backend/server.py`.

Measured on M3/24GB (8 steps, Turbo, **plain text-to-image only**; reference editing, multi-image edits and ControlNet use more memory and time and were not measured at these sizes):

| Size | MP | Time | Decode |
|---|---|---|---|
| 1024×1280 | 1.31 | 6.2 min | ok |
| 1536×2048 | 3.15 | 17.0 min | ok |
| 2048² | 4.19 | 22.6 min | ok |
| 2560² | 6.55 | 46.1 min | ok (ceiling) |
| 2720² | 7.42 | ~47 min | Metal OOM at decode |
| 3072² | 9.44 | ~45 min | Metal OOM at decode |

The bottleneck is VAE decode, not sampling: 2720² and above finish all 8 steps
and then fail while decoding to pixels, so the 4096 schema limit is only a
parameter range. The usable ceiling on this machine is about 6.5 MP (2560²).

Reference-edit timings are a different scale: 768×1376 about 14 min and the
official 1536×2752 about 35–40 min per image (multi-image edit with the three
main LoRAs); these are rough observations from sequence work, not a benchmark.

## 2. Default steps 40 → 8

Upstream defaults to 40 steps, which assumes a non-distilled checkpoint. The
local weight is the Turbo distillation; 8 steps is its design point and
40 steps only amplifies quantization noise (measured: 1580 s, edge_std 5.87,
grain 3.14, flagged `heavy-grain` vs 484 s / 3.82 / 1.94 at 8 steps).

Touched: `src/generation-parameters.ts`, `src/remote.ts`,
`src/generation-request.ts`, `src/workspace-tools.ts`,
`src/client/creation-draft.ts`, `backend/server.py`, `tests/creation-draft.spec.ts`.

## 3. HuggingFace offline is opt-out instead of forced

`backend/server.py` used to hard-set `HF_HUB_OFFLINE=1`, which blocks
downloading ControlNet Union and LoRAs at runtime. Now it uses
`setdefault('HF_HUB_OFFLINE', '0')` so the caller can still force offline via
the environment variable, but the default allows fetches.

## 4. Gallery timeline view

New front-end module `src/client/gallery-timeline.ts` plus a toggle in the
gallery toolbar. Groups jobs by local calendar day (今天 / 昨天 / 前天 / 月日 周X),
newest day first, newest item first inside each day. Each day header shows the
count and collapses on click. The choice persists in
`localStorage["qwen-studio-gallery-timeline"]`.

Files: `src/client/gallery-timeline.ts` (new), `src/client/studio.tsx`,
`src/client/style.ts`.

## Building

```bash
npm ci --ignore-scripts
npm run build          # tsc && tsdown
QWEN_TEST_PYTHON=/path/to/python3.12 npm test
```

`QWEN_TEST_PYTHON` needs Python 3.10+ with Pillow and numpy.

## 5. 与上游的其他差异（身份、更新源、功能）

- **包名与版本线**：本分叉包名 `dsh-qwen-mlx-studio`（上游是 `dsh-qwen-studio`），版本从 4.0.0 起独立计数。
- **更新源**：`src/updates.ts` 的 `REPO` 指向 `sukai616/DSH-Spicy`，不再查上游 Release；该仓库目前没有发布版，检查会提示“不是有效的正式发布版本”，属预期。`link:` 开发链接安装永远不会被更新器覆盖。
- **发布/市场流水线**（`.github/workflows/release.yml`、`market.yml`、`scripts/build-market.mjs`）：已把仓库与包名改为本分叉，但**没有实际跑过**，首次打 tag 前先当作未验证。
- **负向词与 guidance**：本机 Turbo 在 `backend/server.py` 的 `validate()` 里直接拒绝负向词和非 1 的 guidance；`image_mode` 只对远程网关有意义，本机传 `turbo` 会被拒绝。
- **默认尺寸**：3:4 中档 896×1216，七个官方比例各有快稿/中档/官方三档（均为 32 的倍数）。
- **功能增减**（见 git log）：本分叉开发期间加入资源分组（cast）与导入后加入分组、本机多图参考编辑、Agent 导入 LoRA、串行 + 100 条队列的批量提交；移除了视频模块（H3 / 长片）。
- **技能与文档**：三个技能和 `docs/` 的措辞以本机 Turbo 为准；继承自上游、未在本分叉复测的内容（Windows、远程网关、`docs/VERIFICATION.md`）都已标注。
