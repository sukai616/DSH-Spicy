# DSH-Spicy · Agent 安装、配置与使用

包名 `dsh-qwen-mlx-studio`（显示名「图像工坊」）。安装后打开左侧「图像工坊」。这是面向 Apple Silicon 本机 MLX 的**独立分叉**（上游包名为 `dsh-qwen-studio`），默认 8 步 Turbo、尺寸上限 4096（本机真实可用上限见下），与上游不共享版本线、不共享更新源。安装前可以直接阅读下面的技能，安装后由 DSH 注册。

> **哪些路线在本分叉实测过**：Apple Silicon 本机 MLX + Turbo 是主线，数据见 [FORK.md](FORK.md)。Windows NVIDIA 与远程网关两条路线继承自上游，随包提供脚本和文档，**本分叉没有复测**；对用户说明时写“上游已验证、本分叉未复测”，不要写成“本包已验证”。

## 帮新用户从零安装

1. 先读 [部署技能](skills/studio-model-setup/SKILL.md)。按实际系统、GPU、显存/统一内存、磁盘与“是否必须同机”选择后端，主动上网核对当日官方安装说明和模型文件。
2. 选择存放权重的目录时，先实测工作区或当前 DSH 数据卷的空间与写权限，保留其他账户与不可读目录的原有权限。macOS 默认放在图库目录 `~/.dsh/qwen-studio` 之下或用户指定的卷；Windows 数据卷空间充足时可用 `Join-Path $env:DSH_HOME models-runtime`。
3. macOS 走 MLX 路线（见下节）；Windows 同机部署按 [Windows 本机部署](docs/WINDOWS-LOCAL.md) 执行；Linux、AMD 或较小显存应分别核对支持范围，不要假定可用。
4. 交付时列出所用版本、实际 DSH profile、模型来源与首张 PNG 的任务 ID。分别报告「工具已注册 / 模型文件已识别 / 真实生成成功」三层状态。

## 模型和创作任务

- **安装者**先加载 [studio-model-setup](skills/studio-model-setup/SKILL.md)。按设备走 [Mac 图像](docs/SETUP.md)、[本机或远程 CUDA 图像](docs/REMOTE.md)。
- **创作 Agent** 工具、参数和出图路线看 [qwen-image](skills/qwen-image/SKILL.md)，参考图与读图看 [qwen-image-refs](skills/qwen-image-refs/SKILL.md)，分组看 [qwen-image-cast](skills/qwen-image-cast/SKILL.md)，姿势/身形/ControlNet 细节看 [qwen-image-craft](skills/qwen-image-craft/SKILL.md)，漫画/分格序列看 [qwen-image-comic](skills/qwen-image-comic/SKILL.md)，预设/资源/批量/评分看 [qwen-image-manage](skills/qwen-image-manage/SKILL.md)。
- **验收**先读连接和模型清单，再做用户要求的实际出图。分别报告界面/工具、模型文件、真实生成的状态。图片任务用图片 ID 恢复。

## 先确认环境，保留已有数据

1. 确认 DSH 版本、profile 和 DSH_HOME。插件要求 DSH `>=0.2.2-rc.1`。新宿主发布时用实际运行时测试面板和工具；保留开放的版本上限。
2. 先读 profile 的 package.json 和 Qwen 已有设置，只报告必要的非敏感字段。不要打印 API Key、SSH 配置密钥或整份用户配置。
3. 已安装用户：保留 localMfluxDirectory、Python/模型/HF 缓存路径、连接模式、SSH、空闲时间。保留图库的 state、images、trash、assets、loras；不要用示例覆盖它们。预设不需要迁移。
4. 新用户：请根据实际设备选择 Apple Silicon MLX 或用户自己的 NVIDIA 服务器。本项目不提供公共 GPU、预配置服务器地址、个人主机别名或通用密钥。不存在能直接照抄的作者部署。

## 安装：本分叉没有公开市场和 Release

**不要把上游的市场索引（`kingcharleslzy-ai.github.io/...`）或上游 Release 当作安装来源**：它们发布的是另一个包（`dsh-qwen-studio`），装进去会带来 40 步、2048 上限、无时间轴图库等不同默认值，并可能与本分叉的面板、工具重名冲突。本分叉仓库 `sukai616/DSH-Spicy` 目前**没有发布版**，所以也没有可用的市场条目和 SHA256 清单；只有本机开发链接和自己打的 tgz 两种方式：

- **开发/本机使用（推荐）**：见下文「开发、测试、发布」，profile 的依赖写 `link:<源码仓库绝对路径>`。
- **tgz 分发**：在源码仓库 `npm ci --ignore-scripts && npm run check && npm pack`，得到 `dsh-qwen-mlx-studio-<版本>.tgz`，自己记录并核对 SHA256。再在 profile 的 `package.json` 里依赖 `file:<tgz 绝对路径>` 并 `pnpm install`。**桌面 profile 不要用 `dsh plugin` 子命令**，那是 CLI/无界面 profile 才能用的入口：`dsh plugin --profile <实际profile> add <tgz 绝对路径>`；macOS 没有全局 dsh 时用 `/bin/sh "/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh" plugin --profile <实际profile> add <tgz 绝对路径>`。
- 桌面 Agent 可用 `plugin_manager` 的 `install_bundle` 安装已校验的本地 tgz。随后检查**当前会话**是否已注册图像工具；已就绪就继续部署。宿主提示必须重新加载时由用户选择合适的时机。
- 预编译 tgz 安装不需要全局 npm、tsc 或 Git；源码开发才需要 Node.js 和 `npm ci --ignore-scripts && npm run check`。模型权重另行准备。
- 远程 Qwen 网关是独立 Python 进程；改网关代码后用部署时配置的计划任务（Windows）或 systemd 等服务管理器重启，不要在 SSH 会话里直接 `Start-Process`/后台启动（会话结束会被回收）。

## 本机 Mac：完整模型与 Python 环境

见 [docs/SETUP.md](docs/SETUP.md)。本机需要 Apple Silicon、Python 3.12、MFLUX 0.22.0 和**完整的 Qwen-Image-2.1-Turbo checkpoint**（Hugging Face `Qwen/Qwen-Image-2.1-Turbo`，Diffusers 目录布局）。它不是预先转换好的 MLX 权重，MFLUX 加载时按 `QWEN_QUANTIZE`（默认 8）即时量化。不要换成基础模型 `Qwen/Qwen-Image-2.1`：插件默认按 Turbo 族（固定 8 步、无 CFG）处理。`scripts/setup-local.sh` 只创建虚拟环境/安装 MFLUX，不下载模型、不启动常驻服务。

| 设置 | 新用户如何填写 |
| --- | --- |
| localMfluxDirectory | 自己选定的图库与任务目录；空白使用当前账户的 `~/.dsh/qwen-studio` |
| pythonPath | 含 MFLUX 的 venv 的 Python；空白解析为 `<图库>/venv/bin/python`；Windows 为 `<图库>/venv/Scripts/python.exe` |
| modelPath | 已准备好的完整 Turbo checkpoint 目录；空白解析为 `<图库>/models/qwen-image-2.1`（目录名不代表权重族，里面应是 Turbo 权重，软链接到别处也可以） |
| hfHome | 共享组件缓存；留空按环境变量/当前账户默认缓存解析 |
| loraDirectory | 可选自定义 LoRA 文件夹；同时合并托管资源和 `<图库>/loras` |
| localMfluxIdleMinutes | 统一空闲卸载时间，默认 10 分钟；仅空闲时卸载 |

设置页显示实际生效值和来源。脚本默认创建的 venv 目录与图库的默认 Python 路径不一定相同：安装后务必填写脚本打印的 Python 路径，不要误以为安装脚本已自动配置 DSH。原生编辑需要 checkpoint 的视觉组件和 QwenImage21Edit API，单个权重文件或纯文生图导出不够。

**本机的真实边界（24GB 统一内存）**：生成只能串行；总像素超过约 6.5MP（2560×2560）会在采样跑完后解码处显存不足而失败。工具 schema 放行到 4096 只是参数范围，不代表能出图，数据见 [FORK.md](FORK.md)。

## 远程 NVIDIA：先部署，再填写自己的连接信息（继承自上游）

客户端导入/评分也需要 Python：按 [docs/SETUP.md](docs/SETUP.md) 运行客户端依赖脚本并填写打印的解释器路径。

按 [docs/REMOTE.md](docs/REMOTE.md) 部署配套 ComfyUI、网关及指定模型。普通 OpenAI Images API 只具备基础文生图；ComfyUI 的 8188 地址不能直接当作 `/v1` 网关。

- 直连：填用户自己的 `https://<自己的网关>/v1`、模型名及服务要求的密钥。网关默认只监听 loopback；对外部署需要用户配置鉴权、TLS 或私有网络转发。
- 按需 SSH：先在本机建立可信任、公钥可登录的 SSH 别名，例如 `my-qwen-server`。插件填这个别名、远程网关端口和本机转发 URL，例如 `http://127.0.0.1:19488/v1`。该地址只是自己电脑的 loopback，不是作者服务器地址。
- SSH 仅在提交生图时建立；浏览图库、资源和预设不建立隧道。任务结束后按统一空闲时间卸载模型，确认后断开。
- 不要改系统代理、Tailscale 或防火墙来安装插件；连接故障先查 URL、模型名、网关健康、SSH 密钥信任及端口冲突。
- 插件更新只更新 DSH 插件。远程 Python 网关、ComfyUI、自定义节点、Python 库和模型权重需要独立部署/升级；先等所有任务结束，再备份服务器脚本进行替换。不能宣称升级插件就更新了服务器。

## 在会话里工作：优先使用官方注册工具

启用后自动注册七个技能，无需复制技能目录：`qwen-image`（工具与参数的判断正本）、`qwen-image-refs`（读图、搜图、导入）、`qwen-image-cast`（固定角色分组）、`qwen-image-craft`（姿势/身形/ControlNet/评测）、`qwen-image-comic`（分格叙事/漫画序列）、`qwen-image-manage`（预设与资源选择、远程进度、批量队列、图库检索、评分）、`studio-model-setup`（安装部署）。除 `qwen-image` 外都是按需加载，核心规则仍在 `qwen-image`。`qwen-image-comic` 的核心多格路线已有本机 24GB 实测，未验证项（如自动排版）在技能里已逐条标注，按技能标注执行即可；需要补实测时见仓库中的维护者手册（不随包分发）。工作流的完整参数说明见 [skills/qwen-image/SKILL.md](skills/qwen-image/SKILL.md)。共注册 17 个工具，分组与边界见 [docs/TOOLS.md](docs/TOOLS.md)；下面是出图最常用的六个：

1. `qwen_image_connection`：读取运行位置和空闲时间；用户要求时实时切换。生成中不切换，不擅自跨后端重试。
2. `qwen_image_resources`：查询真实 LoRA、输入图片和 `reference_edit.supported`。不要猜路径/资源 ID。
3. `qwen_image_import`：将公开图片直链、本机文件或真实附件导入，得到 source/control/mask ID。搜索参考图时使用会话自己的搜索工具，再导入直链；不要求用户手动打开图库。
4. `qwen_image_presets`：list/load 读当前预设及 revision；修改时先 load，合并用户所需字段，再 save 完整配置并传 revision。只配置/保存时不生成。加载不自动覆盖创作页草稿。
5. `qwen_generate_image`：明确要求生图时提交；本机/远程、面板/会话走同一持久任务队列。返回真实 ID 和图片附件。
6. `qwen_image_status`：超时或切页后按 ID 查询原任务，不重复提交，不绕去执行独立推理脚本。

带 LoRA、结构控制、局部重绘等高级设置时，先用 `qwen_image_plan` 推荐方案、等用户在方案卡片或高级设置里确认，再用 `qwen_generate_image(plan_id)` 出图（见 [qwen-image](skills/qwen-image/SKILL.md)「方案与确认」）。

其余工具：`qwen_image_plan`、`qwen_image_batch`、`qwen_image_jobs`、`qwen_image_cancel`、`qwen_image_gallery`、`qwen_image_import_many`、`qwen_image_export`、`qwen_image_score`、`qwen_image_reroll`、`qwen_image_cast`（固定角色分组）、`qwen_image_inspect`（把资源/任务图片复制成 `read_image` 可读副本，读图前必用）。

参数规则（本机 Turbo）：默认尺寸 3:4 中档 896×1216；步数 8；guidance 只能是 1；**不接受负向词**，请求会在提交时被拒绝，要避免的元素改写成正面描述；不传 `image_mode`（它只用于远程网关）。远程质量档才可使用负向词与大于 1 的 guidance，此时只传负向词会把 guidance 自动抬到 2.5。

原生编辑为 `reference_mode=edit`，先确认能力，仅 linear、32 倍数尺寸，不与 ControlNet/蒙版混用，从纯噪声按默认步数采样（Turbo 为 8 步），支持 2–8 张参考图。参考变体为 variation + change_strength。LoRA 权重、控制强度、源图、蒙版、采样参数均可进入整套预设；不能将密钥或连接信息存成分享预设。隐私图库只改变图库筛选，对话图片/进度照常显示，并非加密或访问控制。

## 更新、备份、回滚

设置中「插件更新」：自动检查默认开，6 小时一次，启动后约 30 秒首次检查；自动安装默认关。两个开关独立：关闭自动检查后不触发周期自动安装，手动检查只检查。

**更新源是本分叉自己的仓库 `sukai616/DSH-Spicy`，不是上游。** 该仓库目前没有发布版，所以检查会报“不是有效的正式发布版本”，这是预期状态，不是故障；不会把上游版本装进来。**以 `link:` 开发链接安装时，更新器直接拒绝覆盖**（“开发源码链接不自动覆盖”），自动安装开关对它无效。只有 `file:` tgz 安装才会走自动安装，并且要等本分叉将来发布了符合规范的 Release 才会触发。

开启自动安装后：验证正式版、SHA256 和当前 DSH 兼容范围 → 确认无上传/排队/生成 → 备份旧插件 → 调用原生 DSH 包管理器 → 标记待手动重启。忙碌时约 1 分钟后再尝试；没有自动重启命令。安装失败尝试恢复旧包。安装只处理插件包，模型、图库、预设及服务配置不在升级载荷中。

状态位于 `<profile>/qwen-studio-updates/`：preferences.json、status.json、backups/<ID>/previous.tgz、manifest.json。备份可能含旧版本代码，保留在本机，不上传。不会自动清理用户备份。

无界面可用时，在**已安装包**目录运行 `node bin/qwen-studio-maintain.mjs status|check|install|backups`；回滚用 `node bin/qwen-studio-maintain.mjs rollback <真实备份ID>`。CLI 也检查未结束任务。`DSH_QWEN_CLI` 可指定本机 DSH CLI 可执行文件；macOS 自动寻找标准桌面版入口。Linux 需要 PATH 上有 dsh；其他平台应先确认可执行 CLI，不宣称所有平台都已实测。

## 收藏记录损坏与性能

收藏/归档保存在 `<图库>/state/gallery.json`。写入前将原有有效标记保存到 gallery.json.bak。损坏、权限错误或主文件意外消失时停止写入并提示，不按空记录覆盖。用户可在插件设置 → 收藏记录恢复中恢复上次标记，损坏文件另存为 gallery.damaged-*.json；图片不动。若备份也损坏，停止操作，保留两份文件并由用户选其他备份恢复。

图库通过目录监听、活动任务刷新和最长 30 秒对账维持增量索引；健康与进度轮询使用版本/增量响应，不重复发送全部历史图片。切换页面和会话不会取消任务。

## 开发、测试、发布

**本机开发用 link 模式，不要用 tgz**。profile 的 `package.json` 把插件依赖写成：

```json
"dsh-qwen-mlx-studio": "link:/绝对路径/DSH-Spicy-upstream"
```

（目录名 `DSH-Spicy-upstream` 只是本机历史命名，里面的代码是本分叉，不是上游副本。）这样 `node_modules/dsh-qwen-mlx-studio` 是指向源码仓库的符号链接，`skills/`、`docs/`、`backend/` 改动即时可见，只需 `npm run build` 更新 `lib/`，再重启 DSH。

**改完代码/文档后验证是否真的生效**：重启 DSH 只能保证**新会话**拿到新工具表和新技能正文，**当前会话不会刷新**。验证顺序：

1. `grep -c qwen_generate_image <profile>/node_modules/dsh-qwen-mlx-studio/lib/index.js` —— 产物里有不算生效。
2. `curl -s -o /dev/null -w "%{http_code}" http://127.0.0.1:<GUI端口>/api/qwen-studio/state` —— 200 说明插件进程在跑、路由已注册。
3. **在新会话里确认工具清单**（当前会话里没有就新建会话再试）；改了技能文本的，在新会话确认读到的是新正文。

三步都过了才算"改动已生效"。只做 1、2 就宣称"已生效"是错的——工具表是会话级的，不是进程级的。**不要再手工 `cp -R skills/* <profile>/skills/`**——过去靠复制同步，改文档忘记同步就会让 Agent 读到旧版本。

代价与注意：

- 仓库路径被移动或删除，插件立即失效；换机器或发布分发时仍用 tgz。
- 回滚：把依赖改回 `file:<tgz 绝对路径>` 后 `pnpm install`。
- 桌面 profile 不要用 `dsh plugin` 子命令，只能改 `package.json` + `pnpm install`。

**技能维护约定**（给维护者，不写进技能正文）：
- 技能里带 `<!-- rule: … -->` 标记的是硬规则，`tests/skill-rules.spec.ts` 按标记和关键词检查：措辞可以改写、压缩，不能删规则本身。
- 意图分流、LoRA 组合和参数真值只在 `skills/qwen-image/SKILL.md` 维护，`docs/recipes/workflow-routing-v1.md` 放命令骨架与实测数据；两边各写一遍会漂移。
- 规则要标明适用范围（本机 MLX 模式 / 远程模式）；“实测”只用于本机实测过的内容，其余写“推断”或“未验证”。

`npm run check`、`npm run check:privacy`、`npm run check:package`。源码测试需要 Python 3.10+ 并带 Pillow、numpy、aiohttp，用 `QWEN_TEST_PYTHON=<解释器路径>` 指定（`npm run test:worker` 里的网关测试需要 aiohttp）。隐私检查只允许标准网络校验范围/测试保留地址，不允许个人目录、私有部署 IP 或令牌。使用 `QWEN_PRIVATE_MARKERS` 环境变量做本机额外扫描，绝不把真实标记写进源码或日志。提交前检查 git diff；CI 不加载模型、不开 SSH、不运行 GPU 推理。

发布 vX.Y.Z tag 的流水线（`.github/workflows/release.yml`、`market.yml`）从上游继承，已把仓库、包名改为本分叉，但**没有在本分叉实际跑过**；不要对用户承诺“打 tag 就会有可安装的 Release 和市场条目”，先确认一次真实运行成功。流水线设计是：生成预编译包、SHA256、固定名别名、独立不可变 `bundle-vX.Y.Z` 提交，并发布市场索引；市场不指向需要现场编译的 main。人工 GPU 验收和用户设置校验只能在本机进行，公开记录必须脱敏。请报告测试的实际边界，不以自动测试替代真实 DSH/GPU 验收。
