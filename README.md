# 图像工坊 · dsh-qwen-mlx-studio

> **独立插件**，基于 [DSH-Spicy](https://github.com/kingcharleslzy-ai/DSH-Spicy)（上游包名 `dsh-qwen-studio`，分叉点 3.1.3）分叉，
> 面向 **Apple Silicon 本机 MLX** 的 Qwen-Image-2.1 Turbo 推理做了实测调优。
> 与上游不共享版本线，也不共享更新源：内置更新器只查本分叉仓库 `sukai616/DSH-Spicy` 的 Release（目前还没有发布版），不会把上游版本装进来覆盖本地改动。
> **本仓库没有公开市场条目和 Release**，安装方式见下文「安装」，不要使用上游的市场索引。

## 和上游的差异

所有改动都来自本机实测（M3 / 24 GB / 8bit 量化），数据在 [FORK.md](FORK.md)。结论只对这套硬件成立，其他机器不要照搬耗时和上限。

| 项 | 上游 | 本插件 |
|---|---|---|
| 尺寸上限 | 2048 | 参数放行到 **4096**，但本机 24 GB **真实可用上限约 6.5MP（2560²）**：2720² 起会在 8 步采样跑完后于 VAE 解码处显存不足而失败 |
| 默认步数 | 40 | **8**（Turbo 蒸馏设计点；调高只放大量化噪声） |
| 默认尺寸 | 1024×1024 | **896×1216**（3:4 中档，约 5–6 分钟）；比例必选，官方 7 档各三档：快稿/中档/官方，官方档取自权重包 `aspect_ratios`（约 4.2MP；本机纯文生图约 23 分钟，参考编辑约 35–40 分钟）；三档均为 32 倍数 |
| 负向提示词 | 本机可用 | **本机不可用**（Turbo 是 cfg1 权重；后端 `validate()` 直接拒绝负向词与非 1 的 guidance，报错说明改法；远程质量档仍可用） |
| LoRA | 逐个选择 | **四个一键预设**：纪实真实 / 商业锐利 / 干净美颜 / 清除 |
| 图库 | 网格 | **默认按日历日分组的时间轴**（今天/昨天/前天/…） |
| 作品详情 | 尺寸·步数·种子 | 追加耗时、guidance、scheduler、**LoRA 与权重**、**参考图信息** |
| HF 离线 | 强制开启 | 默认允许联网（`setdefault('HF_HUB_OFFLINE','0')`），ControlNet/LoRA 才能下载；调用方仍可用环境变量强制离线 |

**数据目录仍是 `~/.dsh/qwen-studio`**（`images/` `state/` `loras/`），改名不影响已有图库。
升级本插件不会覆盖作品；从上游迁移过来也能直接读到旧图库。

---


## 让 DSH Agent 帮你装

在已配置对话模型的 DeepSeek Harness 会话里，复制并发送下面整行（链接是**本分叉**，不是上游）：

```text
帮我装 DSH-Spicy 分叉版（dsh-qwen-mlx-studio），在本机 Mac 生图。https://github.com/sukai616/DSH-Spicy
```

Agent 会读仓库根目录的 AGENTS.md 和部署技能。由于本分叉没有 Release，安装走「本地源码链接」或「自己打包的 tgz」，需要你的机器上有 Node.js 22.19+ 和 Git；权重（约几十 GB）需另行下载。

> 上游曾在 Windows 11 + RTX 4090 D 24 GB 的空白会话里验证过同类安装流程（[Windows 安装与验收](docs/WINDOWS-LOCAL.md)）。那是**上游版本**的记录，本分叉没有复测。

<div align="center">

![DSH-Spicy · Image](docs/media/hero.svg)

**面向 purge 用户的 NSFW 内容创作插件**

在 DeepSeek Harness 中制作 **NSFW 成人向图像**。从成年虚构角色的一张定妆照开始，用 Qwen Image 2.1 调整造型、光线和构图，配合 LoRA、ControlNet、蒙版与多图参考完成整套创作。运行在本机 Apple Silicon MLX 或你自己的远程 GPU 上。

[![CI](https://github.com/sukai616/DSH-Spicy/actions/workflows/ci.yml/badge.svg)](https://github.com/sukai616/DSH-Spicy/actions/workflows/ci.yml)

[源码仓库](https://github.com/sukai616/DSH-Spicy) · [Agent 安装手册](AGENTS.md) · [模型部署技能](skills/studio-model-setup/SKILL.md) · [English](README.en.md)

</div>

## NSFW 创作可以做什么

| 创作环节 | 在 DSH-Spicy 中怎么做 |
| --- | --- |
| 成人向写真与插画 | 用提示词生成成年虚构角色的定妆照，加载后端支持的 LoRA 统一画风，或用蒙版只重绘服饰、背景等选区。 |
| 固定角色反复出图 | 把同一个角色的脸、身材、穿搭、场景归成一个「分组」，之后只说「用某个人出图」，参考图与提示词自动带出。 |
| 多图参考与局部重绘 | 脸 + 身材 + 服装多图联合编辑；或只重绘背景、服饰等选区，保留原像素。 |

## 安装

要求 DSH **0.2.2-rc.1 或更新版本**。**本分叉没有公开市场条目和 Release**，请不要添加上游的市场索引（那会装进另一个包 `dsh-qwen-studio`，默认值不同）。两种方式：

**① 本机源码链接（开发和自用推荐）**

```sh
git clone https://github.com/sukai616/DSH-Spicy.git && cd DSH-Spicy
npm ci --ignore-scripts && npm run build
# 然后把 profile 的 package.json 依赖写成 link:<上面目录的绝对路径>，重启 DSH
#   "dsh-qwen-mlx-studio": "link:/绝对路径/DSH-Spicy"
```

`skills/`、`docs/`、`backend/` 改动即时可见；改了 `src/` 需重新 `npm run build`。链接安装不会被内置更新器覆盖。

**② 自己打包的 tgz**

```sh
npm ci --ignore-scripts && npm run check && npm pack   # 得到 dsh-qwen-mlx-studio-<版本>.tgz
# 记录并核对 SHA256；桌面 profile 在 package.json 依赖里写 file:<tgz 绝对路径>，再 pnpm install
```

桌面版 profile **不能**用 `dsh plugin` 子命令，只能改 `package.json` + `pnpm install`（CLI/无界面 profile 才能用 `dsh plugin --profile <名称> add <tgz>`）。

**从上游迁移**：图库目录仍是 `~/.dsh/qwen-studio`，已有作品、预设沿用原位置；先在 profile 里把 `dsh-qwen-studio` 依赖换成本包，不要两个同时启用。与环境相关步骤见 [Agent 安装手册](AGENTS.md)。

## 打开左栏「创作」，或直接在对话里说

| 要做什么 | 可以这样说 | 交付结果 |
| --- | --- | --- |
| 画图、局部重绘或参考编辑 | 把这只蓝色陶杯改成水彩，保留把手和构图。 | 图像附件、图库记录、任务 ID |
| 用固定角色出图 | 用角色B的身体 + 角色A的脸，画一张靠窗坐着的。 | 分组复用、角色身份锁定 |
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
| [qwen-image](skills/qwen-image/SKILL.md) | 图像、编辑、分组与任务恢复（判断正本） |
| [qwen-image-refs](skills/qwen-image-refs/SKILL.md) | 读图补提示词、搜索与导入参考图（按需加载） |
| [qwen-image-cast](skills/qwen-image-cast/SKILL.md) | 固定角色分组（按需加载） |
| [qwen-image-craft](skills/qwen-image-craft/SKILL.md) | 姿势与角度、身形比例、ControlNet、三视图、评测（按需加载） |
| [qwen-image-comic](skills/qwen-image-comic/SKILL.md) | 漫画/分格叙事：访谈、角色锁定、分镜表、逐格生成与重绘（按需加载） |
| [qwen-image-manage](skills/qwen-image-manage/SKILL.md) | 预设与资源选择、远程进度、批量队列、图库检索、客观评分（按需加载） |

## 实际图像示例

| 参考照片 | Qwen 原生参考编辑 |
| --- | --- |
| <img src="docs/media/reference-cup.png" width="275" alt="蓝色陶杯参考照片"> | <img src="docs/media/mlx-native-edit.png" width="275" alt="保留杯形的水彩输出"> |

示例来自上游早期版本（20 步，尚未改用 Turbo 8 步）的本机 MLX 实测，用来展示“保留杯形、改成水彩”的效果，不代表当前默认参数的画质。原图与编辑图的署名和 CC BY-SA 条款见 [素材说明](docs/media/CREDITS.md)。[图像操作与参数](docs/SETUP.md) · [历史验证记录](docs/VERIFICATION.md) · [更新记录](CHANGELOG.md)。

开发环境使用 Node 22.19+ 或 24+、Python 3.12。执行 `npm ci --ignore-scripts`、`npm run check`、`npm run check:privacy`、`npm run check:package`。第三方组件归属见 [NOTICE](NOTICE)，模型许可见各模型卡。
