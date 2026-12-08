---
name: studio-model-setup
description: 安装与迁移 DSH-Spicy（dsh-qwen-mlx-studio 分叉）插件，并在 Apple Silicon Mac 本机或 NVIDIA GPU（本机/远程）上准备 Qwen Image 2.1 Turbo 权重、Python 环境与连接配置。
whenToUse: 安装或升级创作插件、准备图像模型、配置 GPU 或 SSH、排查模型缺失及首次运行时使用。
---

# 根据实际设备部署

## 先分清这个插件的主线

本包是 `dsh-qwen-mlx-studio`，**主线是 Apple Silicon 本机 MLX + Qwen Image 2.1 Turbo（8 步、无 CFG）**，已在作者的 M3 / 24GB 上实测。Windows + NVIDIA 和远程网关这两条路线**继承自上游**，随包提供脚本与文档，但本分叉没有重新实机验收；走这两条路时，把它们说成“上游已验证、本分叉未复测”，不要说成“本包已验证”。

文档里写“包内路径以安装包根目录为基准”：`skills/`、`docs/`、`backend/` 都在包根目录下。安装前读不到包时，从本分叉的 GitHub 仓库 `sukai616/DSH-Spicy` 读同名文件，**不要去上游 `kingcharleslzy-ai/DSH-Spicy` 找**，那是包名不同（`dsh-qwen-studio`）、默认值也不同的另一个包（40 步、2048 上限、无时间轴图库）。

## 开始前先获取现场事实

1. **会话自查。** 确认 DSH 会话有可运行、能调用工具的对话模型。DSH 显示「暂无可用模型」或 `no API key` 时，用户需要先在 DSH 模型设置里完成登录或配置凭据；图像网关密钥只用于连接图像后端，两者不是一回事。
2. **在 DSH 端和推理端分别检查**：系统、架构、驱动、显存/统一内存、可用磁盘、Python 与 DSH 版本、是否已有权重、占用端口。区分“必须完全同机”和“允许自己的远程 GPU”。
3. **磁盘与下载量**：按目标模型卡里的具体文件合计大小核算；已有文件可按同一 revision 的 SHA-256 验证后复用。共享显卡等其他任务完成再动手。
4. **查新**：用设备型号、系统、驱动、模型变体和具体报错搜索上游。优先看 PyTorch 安装选择器、ComfyUI 安装文档与发布说明、MFLUX 的 Qwen21 文档、Hugging Face 发布者的模型卡与文件清单；社区攻略只用来找线索，再核对日期、平台、CUDA wheel、节点类型与权重格式。记录实际用过的来源、提交、包版本与实测结果。新版更适合设备时，先在独立环境用同一小样验证再决定是否采用；改模型前先核对 DSH 工具的接口、工作流节点和输入输出。设备不支持某后端时，说明具体阻点，给出可行的同机或远程选项由用户决定。

## 路线

### 1. 安装插件（本分叉没有公开市场和 Release）

完整步骤只在 `AGENTS.md` 的“安装”一节维护（避免两处各写一遍而漂移），这里只留判断要点：

- **推荐 `link:` 开发链接**（`"dsh-qwen-mlx-studio": "link:<源码仓库绝对路径>"`，源码仓库先 `npm run build`，再重启 DSH）；换机器或备份才用自己 `npm pack` 出的 tgz（`file:<绝对路径>` + `pnpm install`）。桌面 profile 不要用 `dsh plugin` 子命令。
- **不要**用上游的市场索引或 Release：那是另一个包，会覆盖本分叉的默认值和图库时间轴。
- 桌面 Agent 可用宿主 `plugin_manager`（`list_bundles` 查包名，`install_bundle` 装已校验的本地 tgz）；安装后在**当前会话**检查工具是否已注册，没有就按 `qwen-image` 的“先确认工具在不在”处理。
- 保留旧连接、模型、预设、图库与附件；失败时回退到上一个依赖写法。

### 2. Apple Silicon 本机（主线）

1. 用 Python 3.12 执行 `scripts/setup-local.sh <venv 目录>`，把脚本打印的解释器路径填进设置（该脚本只建 venv、装 MFLUX，不下载模型、不改 DSH 设置）。
2. **准备 Turbo checkpoint**：Hugging Face 上的 `Qwen/Qwen-Image-2.1-Turbo`，保持 Diffusers 目录布局（`model_index.json`、`transformer`、`text_encoder`、`vae`、`processor`、`scheduler`）。它**不是预先转换好的 MLX 权重**：MFLUX 加载时按 `QWEN_QUANTIZE`（默认 8）即时量化。只下一个 safetensors、或只有纯文本导出，都不算完整模型，原生编辑还要求 `text_encoder` 含视觉组件和 `processor` 目录。**不要下基础模型 `Qwen/Qwen-Image-2.1`**：插件默认按 Turbo 族（`QWEN_MODEL_FAMILY=qwen-image-2.1-turbo`，固定 8 步、无 CFG）处理；要用基础权重必须另设 `QWEN_MODEL_FAMILY=qwen-image-2.1`，并接受 CFG/负向词的另一套语义，本分叉的默认值和实测数据都不适用于它。
3. 在设置里填 Python、模型目录、图库目录（默认 `~/.dsh/qwen-studio`），然后用 `qwen_image_connection(action="status")` 和 `qwen_image_resources` 读取真实状态。详见 `docs/SETUP.md`。
4. 24GB 统一内存的现实边界：单张约占十几 GB，**只能串行**；总像素超过约 6.5MP（2560²）会在采样结束后解码阶段显存不足，不要为“试试能不能出”提交大图。

### 3. 本机或远程 NVIDIA（继承自上游）

按 `docs/REMOTE.md` 安装专用 ComfyUI、基础权重及所需可选权重，复制网关、工作流和自定义节点，用自己的私有配置启动网关。DSH 图像选「远程」，即使 GPU 在同机（同机用回环 `/v1` 地址）；异机用已配置公钥的 SSH 别名或用户部署的受保护网关。读取能力接口后，再确认当前后端支持所需的编辑模式。

**Windows 首装**从 [Windows 本机部署](../../docs/WINDOWS-LOCAL.md) 开始：先在实际登录的桌面会话运行只读终端命令；若命令连输出都没有，记录退出码，按 [Windows 会话与目录诊断](../../docs/WINDOWS-LOCAL.md#让自己的-ai-代装) 检查账户、TEMP 和 DSH 的启动方式，并保留系统账户的原有权限。工作区与 DSH 数据目录可能在不同磁盘，按空间和实测写权限选专用子目录，缓存也放在同一卷（见 [选择部署位置](../../docs/WINDOWS-LOCAL.md#1-确认设备安装-dsh)）。运行 DSH 的 Windows 机器必须自己完成最后的生成。

## 验收：三层分开报告

1. **工具已注册**：当前会话能列出 `qwen_generate_image` 等工具。重启 DSH 只刷新**新会话**，已打开的会话仍是旧工具表。
2. **模型文件已识别**：`qwen_image_resources` 的 `reference_edit.supported` 与连接状态；列出本次实际用到的版本、路径和（下载时的）校验结果。
3. **真实生成成功**：用户要求出样时，先交付一张完成图，再做目标档位；用当前会话提交新任务，返回真实任务 ID 与图片附件。只给命令、链接或建议，不算验收。

排查按「profile → 连接 → 权重/节点 → 任务」逐层定位。共享 GPU 时串行提交，不通过另一个后端重复生成。已有可用部署且用户允许复用时，保留原配置，并说明哪些组件沿用、哪些由本次安装。保留私有配置，只报告所需且已脱敏的状态。

## LoRA 资源库

- 插件扫描三个目录：`<图库>/assets/loras`（导入/下载的）、`<图库>/loras`、设置里的自定义 LoRA 目录。只放 Qwen-Image-2.1 的 `.safetensors`。
- 每个 LoRA 旁放同名 `.json` 说明（用途、触发词、推荐权重、模式），格式见 [LORA-METADATA](../../docs/LORA-METADATA.md)；没有说明的 LoRA 也能用，但 Agent 推荐时只能按文件名猜。
- 迁移或新装时把 `.safetensors` 和同名 `.json` 一起拷；同一个文件不要在两个目录各放一份，资源列表会出现两次。

## 维护边界

新装、连接配置、更新或故障诊断时，先阅读包根目录的 AGENTS.md。所有服务器地址、SSH 别名、目录和密钥由用户自行提供/选择；不要复制作者部署或猜测路径。自动检查默认开、自动安装默认关；维护不等于生成，不启动模型或 SSH。升级、回滚前检查任务，安装完成后提示用户择时手动重启，不能终止现有会话。图库收藏记录损坏时停止写入，从设置中的收藏备份恢复；不要删 gallery.json 以“修复”。

## Windows 与远程依赖排错

远程模式的图片导入也需要客户端 Python/Pillow，评分需要 numpy。缺失时报告实际解释器路径和错误，按用户授权参考 AGENTS.md 与 docs/SETUP.md 的 setup-image-python.py 安装；不要把本机依赖错误归因于远程 GPU。Windows 路径使用实际返回值，保留空格和中文；不拼接 shell 命令。多图任务查询/重投应保留 source_image_ids 全部引用。

日常出图读 `qwen-image`。已部署环境只调整本次所需设置。
