# DSH-Spicy (`dsh-qwen-mlx-studio`)

> An independent fork of [DSH-Spicy](https://github.com/kingcharleslzy-ai/DSH-Spicy) (upstream package `dsh-qwen-studio`, forked at 3.1.3), tuned for **local Apple Silicon MLX** inference with Qwen-Image-2.1 Turbo.
> It shares neither a version line nor an update source with upstream: the built-in updater only checks releases of this fork (`sukai616/DSH-Spicy`, no release published yet), so an upstream release never overwrites local changes.
> **This repository has no public market entry or release.** Do not add the upstream market index; see "Install" below.

## Differences from upstream

All values come from measurements on one machine (M3 / 24 GB / 8-bit quantization); see [FORK.md](FORK.md). Do not copy the timings or limits to other hardware.

| Item | Upstream | This fork |
| --- | --- | --- |
| Size limit | 2048 | Parameters allow up to 4096, but the real limit on a 24 GB Mac is about 6.5 MP (2560²): from 2720² the 8 steps finish and then Metal runs out of memory while decoding |
| Default steps | 40 | 8 (the Turbo distillation's design point; more steps only amplify quantization noise) |
| Default size | 1024×1024 | 896×1216 (3:4 medium); every aspect ratio has fast / medium / official tiers, all multiples of 32 |
| Negative prompt | usable locally | **Not available locally** (Turbo is a CFG-1 checkpoint; the worker rejects negative prompts and guidance ≠ 1). The remote quality mode still supports them |
| Gallery | grid | grouped by calendar day (timeline) |

## Install

Requires DSH 0.2.2-rc.1 or later. There is no market entry or release for this fork. Two options:

1. **Local source link (recommended for development and personal use)**: clone this repository, run `npm ci --ignore-scripts && npm run build`, then point the profile dependency at it: `"dsh-qwen-mlx-studio": "link:/absolute/path/to/DSH-Spicy"`, and restart DSH. Link installs are never overwritten by the updater.
2. **Your own tgz**: `npm run check && npm pack`, record its SHA256, and set `"dsh-qwen-mlx-studio": "file:/absolute/path/to/….tgz"` followed by `pnpm install`. The desktop profile cannot use the `dsh plugin` subcommand; only CLI/headless profiles can.

Details for agents: [AGENTS.md](AGENTS.md). Windows NVIDIA and remote-gateway routes are inherited from upstream and were **not re-tested in this fork**: [GPU gateway](docs/REMOTE.md), [Windows setup (Chinese)](docs/WINDOWS-LOCAL.md).

## Choose a backend

| Task | Runtime | Setup |
| --- | --- | --- |
| Qwen images, native editing, LoRA and masks | Apple Silicon, Python 3.12, MFLUX and the full Qwen-Image-2.1-Turbo checkpoint | [Local image setup](docs/SETUP.md) |
| Self-hosted Qwen images | NVIDIA server or same-machine gateway, ComfyUI, direct connection or SSH (upstream route) | [GPU gateway](docs/REMOTE.md) |

The plugin ships code and workflows. Obtain the models for your selected backend under their respective licenses.

## Work with the agent

- **“Paint a blue ceramic cup in watercolor.”** The image tool returns a gallery job and an image attachment.
- **“Keep this character and put her in a different room.”** Reuse the resource group by name; the reference images and prompt sentences come along automatically.
- **“Give me twenty variations and I'll pick.”** Submit a batch, then check progress by job id.

Seven skills register with DSH: [model setup](skills/studio-model-setup/SKILL.md), [creative routing](skills/studio-creation/SKILL.md), [image tools](skills/qwen-image/SKILL.md), and [reference images](skills/qwen-image-refs/SKILL.md), [character groups](skills/qwen-image-cast/SKILL.md) [craft details](skills/qwen-image-craft/SKILL.md) (pose, proportions, ControlNet) and [comic sequences](skills/qwen-image-comic/SKILL.md); the last four load on demand. [Release history](CHANGELOG.md) · [Third-party notices](NOTICE).
