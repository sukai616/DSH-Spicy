# 图像工坊 · dsh-qwen-mlx-studio

> **独立插件**，基于 [DSH-Spicy](https://github.com/kingcharleslzy-ai/DSH-Spicy)（`dsh-qwen-studio` 3.1.3）分叉，
> 面向 **Apple Silicon 本机 MLX** 的 Qwen-Image-2.1 Turbo 推理做了实测调优。
> 与上游不共享版本线：`dshUpdate` 关联已移除，不会把本地改动顶回官方版本。

## 和上游的差异

所有改动都来自本机实测（M3 / 24 GB / 8bit 量化），数据在 [FORK.md](FORK.md)。

| 项 | 上游 | 本插件 |
|---|---|---|
| 尺寸上限 | 2048 | **4096**（模型实测稳定边界 2560²，再高 VAE 解码 OOM） |
| 默认步数 | 40 | **8**（Turbo 蒸馏设计点；调高只放大量化噪声） |
| 默认尺寸 | 1024×1024 | **896×1216**（3:4 中档，约 5–6 分钟）；比例必选，官方 7 档各三档：快稿/中档/官方，官方档取自权重包 `aspect_ratios`（约 4.2MP，本机约 35–40 分钟）；三档均为 32 倍数 |
| 负向提示词 | 本机可用 | **本机禁用**（Turbo 是 cfg1 权重；后端 `validate()` 直接拒绝负向词与非 1 的 guidance，报错说明改法） |
| LoRA | 逐个选择 | **四个一键预设**：纪实真实 / 商业锐利 / 干净美颜 / 清除 |
| 图库 | 网格 | **默认按日历日分组的时间轴**（今天/昨天/前天/…） |
| 作品详情 | 尺寸·步数·种子 | 追加耗时、guidance、scheduler、**LoRA 与权重**、**参考图信息** |
| HF 离线 | 强制开启 | `setdefault('0')`，ControlNet/LoRA 才能下载 |

**数据目录仍是 `~/.dsh/qwen-studio`**（`images/` `state/` `loras/`），改名不影响已有图库。
升级本插件不会覆盖作品；从上游迁移过来也能直接读到旧图库。

---


## 把这句话发给你的 DSH Agent

在已配置对话模型的 DeepSeek Harness 会话里，复制并发送下面整行：

```text
帮我装 DSH-Spicy，在本机生图。https://github.com/kingcharleslzy-ai/DSH-Spicy
```

在 Windows 11、RTX 4090 D 24 GB 的空白测试会话里，Agent 从这个链接找到教程、安装插件、准备权重，并通过 DSH 交付了一张 PNG。测试使用有足够空间的可写工作区，用户按 DSH 提示确认了安装和本机服务权限。需要运行环境与缓存空间。[Windows 安装与验收](docs/WINDOWS-LOCAL.md)

<div align="center">

![DSH-Spicy · Image](docs/media/hero.svg)

**完美适配 purge 的 nsfw content creation 插件**

在 DeepSeek Harness 中制作 **NSFW 成人向图像**。从成年虚构角色的一张定妆照开始，用 Qwen Image 2.1 调整造型、光线和构图，配合 LoRA、ControlNet、蒙版与多图参考完成整套创作。运行在本机 Apple Silicon MLX 或你自己的远程 GPU 上。

[![Release](https://img.shields.io/github/v/release/kingcharleslzy-ai/DSH-Spicy)](https://github.com/kingcharleslzy-ai/DSH-Spicy/releases/latest) [![CI](https://github.com/kingcharleslzy-ai/DSH-Spicy/actions/workflows/ci.yml/badge.svg)](https://github.com/kingcharleslzy-ai/DSH-Spicy/actions/workflows/ci.yml)

[下载插件](https://github.com/kingcharleslzy-ai/DSH-Spicy/releases/latest) · [Agent 安装手册](AGENTS.md) · [模型部署技能](skills/studio-model-setup/SKILL.md) · [English](README.en.md)

</div>

## NSFW 创作可以做什么

| 创作环节 | 在 DSH-Spicy 中怎么做 |
| --- | --- |
| 成人向写真与插画 | 用提示词生成成年虚构角色的定妆照，加载后端支持的 LoRA 统一画风，或用蒙版只重绘服饰、背景等选区。 |
| 固定角色反复出图 | 把同一个人的脸、身材、穿搭、场景归成一个「分组」，之后只说「用某个人出图」，参考图与提示词自动带出。 |
| 多图参考与局部重绘 | 脸 + 身材 + 服装多图联合编辑；或只重绘背景、服饰等选区，保留原像素。 |

## 安装

DSH **0.2.2-rc.1 或更新版本**。在「插件 → 发现 → 索引源」添加 [本项目市场索引](https://kingcharleslzy-ai.github.io/DSH-Spicy/index.json)，选择 **DSH-Spicy**（安装包 `dsh-qwen-mlx-studio`）。也可以从本项目 Release 下载 `dsh-qwen-mlx-studio-4.0.0.tgz`，校验 SHA256 后从实际 profile 安装。桌面版 profile 禁止 `dsh plugin` 子命令，请改 `package.json` 依赖 + `pnpm install`。桌面版可用插件管理器，CLI 示例：

```sh
pnpm install   # 桌面 profile：先在 package.json 依赖里指向本地 tgz
```

**从旧版本升级**：在上面的新市场索引安装一次，或使用 Release 的 TGZ 原位升级。旧版内置更新器校验旧仓库地址；从 3.0.2 起会检查新仓库。图库、预设与未完成任务沿用原位置。与环境相关步骤见 [Agent 安装手册](AGENTS.md)。

## 打开左栏「创作」，或直接在对话里说

| 要做什么 | 可以这样说 | 交付结果 |
| --- | --- | --- |
| 画图、局部重绘或参考编辑 | 把这只蓝色陶杯改成水彩，保留把手和构图。 | 图像附件、图库记录、任务 ID |
| 用固定角色出图 | 用德妮的身体 + 抖音B 的脸，画一张跪在浴室门口的。 | 分组复用、角色身份锁定 |
| 批量出图 | 同一套参数跑 20 张，回头挑。 | 队列、任务 ID、图库 |

图像页支持 LoRA、ControlNet、蒙版、预设、多图参考、分组复用、检索和批量任务。首次在本机或远程 GPU 部署，可从 [Windows 本机部署与验收](docs/WINDOWS-LOCAL.md) 或 [图像服务器部署](docs/REMOTE.md) 开始。

## 按设备选择模型

| 运行位置 | 配置内容 | 从这里开始 |
| --- | --- | --- |
| Apple Silicon Mac 本机 | MFLUX、完整 Qwen checkpoint | [本机图像部署](docs/SETUP.md) |
| 本机或远程 NVIDIA | Qwen ComfyUI、专用网关、按需 SSH | [图像服务器部署](docs/REMOTE.md) |
| Windows NVIDIA，本机 | Qwen ComfyUI、专用网关、工作流核对 | [Windows 本机部署](docs/WINDOWS-LOCAL.md) |

插件随包提供工作流、桥接和技能。权重、算力、连接和作品由安装者自行管理。可以只配置要用的功能。

## 给安装插件的 Agent

> 请先读仓库根目录 AGENTS.md，检查我当前的 DSH profile 和已有模型。按 studio-model-setup 配置我选择的后端，告诉我哪些检查已通过，再用我指定的素材完成一次创作。

| 自动注册的技能 | 何时使用 |
| --- | --- |
| [studio-model-setup](skills/studio-model-setup/SKILL.md) | 安装、升级、模型与连接诊断 |
| [studio-creation](skills/studio-creation/SKILL.md) | 选择创作入口：直接出图，还是先找参考再编辑 |
| [qwen-image](skills/qwen-image/SKILL.md) | 图像、编辑、资源、分组、预设、批量与任务恢复 |

## 实际图像示例

| 参考照片 | Qwen 原生参考编辑 |
| --- | --- |
| <img src="docs/media/reference-cup.png" width="275" alt="蓝色陶杯参考照片"> | <img src="docs/media/mlx-native-edit.png" width="275" alt="保留杯形的水彩输出"> |

示例来自此前 Qwen 图像版的本机 MLX 实测。原图与编辑图的署名和 CC BY-SA 条款见 [素材说明](docs/media/CREDITS.md)。[图像操作与参数](docs/SETUP.md) · [历史验证记录](docs/VERIFICATION.md) · [更新记录](CHANGELOG.md)。

开发环境使用 Node 22.19+ 或 24+、Python 3.12。执行 `npm ci --ignore-scripts`、`npm run check`、`npm run check:privacy`、`npm run check:package`。第三方组件归属见 [NOTICE](NOTICE)，模型许可见各模型卡。
