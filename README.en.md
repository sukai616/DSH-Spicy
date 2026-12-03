# DSH-Spicy

## Send this to your DSH agent

Open a DeepSeek Harness chat with a configured chat model and send this line:

```text
Install DSH-Spicy and help me generate an image on this computer. https://github.com/kingcharleslzy-ai/DSH-Spicy
```

In a fresh Windows 11 session on an RTX 4090 D (24 GB), the agent followed the repository link, installed the plugin, prepared the weights and returned a 512×512 PNG through DSH. The test used a writable workspace with sufficient free space and the user approved DSH’s installation and service prompts. Weights total tens of GB, plus space for the runtime and cache. [Windows walkthrough](docs/WINDOWS-LOCAL.md)

![DSH-Spicy — Image](docs/media/hero.svg)

**An NSFW content creation plugin for purge.**

Create NSFW images on your own hardware. Design a fictional adult character in Qwen Image 2.1, refine the wardrobe or lighting with masked edits, and keep a character consistent across shots with reusable resource groups. The **图像工坊** sidebar entry opens the image workspace. [中文](README.md)

## Install the compiled plugin

Use DSH 0.2.2-rc.1 or later. Add the [native market index](https://kingcharleslzy-ai.github.io/DSH-Spicy/index.json) under Plugins → Discover → Index sources. Install `dsh-qwen-mlx-studio`. Alternatively, download the TGZ and checksum list from the [latest release](https://github.com/kingcharleslzy-ai/DSH-Spicy/releases/latest), verify the matching checksum, and run `dsh plugin --profile desktop add /absolute/path/to/dsh-qwen-mlx-studio.tgz` for that profile.

For version 3.0.1 or earlier, upgrade in place once using the new index or release TGZ. The earlier built-in updater checks the old repository address. Version 3.0.2 uses the renamed repository. Keep your data home, models, connection settings, presets and attachments. [Agent installation](AGENTS.md)

Windows NVIDIA users can deploy Qwen on the DSH machine. The walkthrough covers model downloads, loopback configuration and the first generated image. [Windows setup and tested results (Chinese)](docs/WINDOWS-LOCAL.md)

## Choose a backend

| Task | Runtime | Setup |
| --- | --- | --- |
| Qwen images, native editing, LoRA and masks | Apple Silicon, Python 3.12, MFLUX and a full checkpoint | [Local image setup](docs/SETUP.md) |
| Self-hosted Qwen images | NVIDIA server or same-machine gateway, ComfyUI, direct connection or SSH | [GPU gateway](docs/REMOTE.md) |
| Windows NVIDIA, local | Qwen ComfyUI, dedicated gateway, workflow check | [Windows setup](docs/WINDOWS-LOCAL.md) |

The plugin ships code and workflows. Obtain the models for your selected backend under their respective licenses.

## Work with the agent

- **“Paint a blue ceramic cup in watercolor.”** The image tool returns a gallery job and an image attachment.
- **“Keep this character and put her in a different room.”** Reuse the resource group by name; the reference images and prompt sentences come along automatically.
- **“Give me twenty variations and I'll pick.”** Submit a batch, then check progress by job id.

Three skills register with DSH: [model setup](skills/studio-model-setup/SKILL.md), [creative routing](skills/studio-creation/SKILL.md), and [image tools](skills/qwen-image/SKILL.md). [Release history](CHANGELOG.md) · [Third-party notices](NOTICE).
