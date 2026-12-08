---
name: qwen-image
description: DSH 图像工作区，生图优先用 qwen_generate_image（本机 Apple Silicon MLX 默认是 Turbo 8 步权重），同步对话进度与图库；用 qwen_image_import 导入网址/本机文件/对话参考图，qwen_image_resources 查资源，qwen_image_plan 给出带 LoRA/结构控制/局部重绘的生图方案并等用户确认，qwen_image_presets 管整套预设，qwen_image_connection 切换本机/远程，qwen_image_cast 管固定角色分组，qwen_image_inspect 把资源/任务图片转成可读副本供读图，qwen_image_batch/jobs/cancel/gallery/export/score/reroll 管批量、队列与检索。原生参考编辑用 reference_mode=edit，多图用 source_image_ids。image_mode=turbo 只用于远程网关。不要用独立脚本代替这些工具出图。
whenToUse: 用户表达任何生图意图（画一张、生成、配图、做成海报、改成某风格、换背景、换装、指定姿势等）时加载并**直接出图**（纯文生图直接出；要用 LoRA、结构控制、局部重绘等高级设置时先用 qwen_image_plan 推荐方案、等用户确认），参数只从插件真实资源与官方预设里选；也用于询问“该用哪条出图路线/这个插件怎么用”、导入参考图或 LoRA、局部重绘、保存或加载图像预设、切换本机/远程、批量提交、查队列/取消任务、检索图库、导出任务文件、查询资源或已有结果。只有用户明确只要提示词文字、只讨论方案、或只想检索已有图片时不生成。
---

# 图像：生成与任务恢复

> **本文是判断正本**：意图分流、LoRA 组合、模型参数真值（步数 / guidance / text_encoder / 尺寸规则）都以这里为准。
> - 命令骨架、完整实测数据、失败模式与验收步骤在 [`docs/recipes/workflow-routing-v1.md`](../../docs/recipes/workflow-routing-v1.md)，本文不复制。
> - 只要安装、连服务器或检查权重，不是出图：用 `studio-model-setup`。
> - 按需加载的补充技能：`qwen-image-refs`（读图、检查/对比结果、UI 裁切合规硬门禁、搜图导入、两趟编辑）、`qwen-image-cast`（固定角色分组与不合规成员改手拼）、`qwen-image-craft`（姿势/角度、身形比例、ControlNet、三视图、量化评测）、`qwen-image-comic`（漫画/四格/条漫/分镜序列）、`qwen-image-manage`（预设保存/加载、远程同步与进度、批量队列、图库检索、客观评分）。日常纯文生图不需要它们。
> - 写法约定：每条规则标明适用范围（本机 / 远程）；“实测”指作者在 M3 / 24GB 上测过，“推断”和“未验证”会单独标出。

## 主流程（每次出图按这个顺序）

1. **弄清要什么**：主体、用途（海报/产品/人像/插画/分镜）、画幅、要不要像某个人、有没有参考图。关键信息缺了又推断不出来，才问一句。
2. **看环境和库**：`qwen_image_plan(action="resources")` 一次拿到运行位置、原生编辑是否可用、尺寸档与耗时、每个 LoRA 的用途说明和内置组合，不必再分别调 connection/resources。
3. **选路线**：先查「按意图选工作流」表；表外需求按 LoRA 说明的 `use_cases`/`description` 匹配。
4. **判断要不要上网找更好的**：条件与做法见「方案与确认」第 3 条，不是每次都搜。
5. **出图**：纯文生图且不用 LoRA → 直接 `qwen_generate_image`；用到 LoRA、结构控制、局部重绘、非默认采样或网上的新 LoRA → 先 `propose` 方案等用户确认。
6. **交付与迭代**：展示附件、保留任务 ID；用户不满意时一次只改一个变量（见「继续调整」）。

## 执行路由

### 「快速验证」是什么意思
<!-- rule: quick-verify -->

用户说「快速验证 / 先跑一张 / 试试图」时，指的是**用最小成本把真实链路跑通一次**，不是「随便写一个 prompt 交差」。最小成本体现在：

- 尺寸：中档 `896×1216`（默认），不要用官方大档；多图 `edit` 用 `448×608` 或 `512×768`
- 步数：8，不改
- 张数：1 张，不 batch
- **不省**：读图、**素材合规预处理**、姿势文字、必需的身份/身材锚点——这些是正确率的前提，省了就变成"验证出一张废图"，成本更高
- **「快速」只压缩尺寸、步数和张数，不压缩正确性**。尤其：参考图带界面叠加层时必须先裁后导，重新拿到资源 ID 再出图——带 UI 的素材提交上去，出来的就是一张要重做的废图，反而更慢。判定与步骤见 `qwen-image-refs` 的「参考图合规与 UI 裁切硬门禁」。

所以快速验证的流程是：读图 → **（素材不合规时）裁剪 + 重新导入拿新 ID** → 写准 prompt → 出 1 张中档 → 报告结果与偏差。**不包括**：跳过读图、跳过素材预处理、用通用站姿顶替、猜一个场景了事。

### 先确认工具在不在（每次会话第一次出图前必做）
<!-- rule: tool-presence -->
**DSH 的工具列表在会话创建时固定**。插件升级、profile 重装或改代码后再重启，**已经打开的会话仍拿旧工具表**：插件里有工具、`/api/qwen-studio/*` 返回 200，但当前会话调不到 `qwen_generate_image`。不要凭感觉断言“环境问题”，按下表判断；探测命令：`curl -s -o /dev/null -w "%{http_code}" http://127.0.0.1:<GUI端口>/api/qwen-studio/state`（`<GUI端口>` 是 DSH 当前的 GUI 端口，设置页或启动日志里能看到；不确定就问用户，不要猜）。

| 观察 | 结论与做法（都要明确告诉用户是哪种） |
|---|---|
| 工具清单里有 `qwen_generate_image` | 直接用，不要为了“绕开”自己拼载荷 |
| 没有，且探测返回 200 | 插件在跑、**本会话工具表是旧的**：说明「本会话未注册工具，需新建会话」，**问用户是否继续**；不要用脚本冒充工具调用 |
| 没有，用户要求先跑通 | 走一次降级链路，结果里写明“降级路径、未验证工具层” |
| 没有，且探测非 200 / 连不上 | 插件没载入：报实际错误，按 `AGENTS.md` 修加载 |

**降级链路（仅当用户明确要求时）**：绕过工具、直接向本机后端服务提交任务，具体步骤只在 `docs/recipes/workflow-routing-v1.md` 的“降级链路”一节，不要凭记忆拼。它跳过了工具层的参数校验、进度卡片、附件回传和图库入库，不能当作“工具已验证”，结果里必须标注。

### 工具使用原则
<!-- rule: no-silent-reroute -->
- 用户要出图时用已注册的 `qwen_generate_image`（统一管理任务、会话进度、附件与图库）；提示词类技能负责画面描述，执行仍走此工具。仅要提示词、解释原理、讨论画面或找已有图片时，不提交生图任务。
- **先看运行位置**（`qwen_image_plan(action="resources")` 的 `environment`，或 `qwen_image_connection(action="status")`）。**本机**加载的就是 Turbo 权重，固定 8 步、无 CFG，**不要传 `image_mode`**（本机会直接拒绝）。**远程网关**才有 `image_mode`：用户说“用 Turbo 快速打样”传 `image_mode="turbo"`（仅纯文生图，不带参考图/LoRA/控制），要质量档传 `"quality"`，省略则沿用插件设置。
- 以当前工具 schema 为准；MFLUX 库、独立脚本或别的技能里写过的能力，不代表插件已接入。网址、本机文件和会话图片附件先用 `qwen_image_import` 导入。参考变体与原生参考编辑是两种模式，不把强度式图生图承诺为指令编辑，也不承诺任意局部像素精确保留。
- 不用终端、Python/MFLUX CLI、旧生图工具、直接 HTTP 请求或手写图库文件**代替插件出图**；不安装软件、不改插件、不手动启动服务。技能和 workflow 文档里的 CLI/Python 命令只用于**素材预处理与评测**（不产出作品图），或**用户明确要求且按降级规则标注**的复现实验。复制、裁剪、缩放图片（包括为读图做缩略图）都属于允许的素材预处理。
- 工具缺失、参数未支持或失败时，如实说明并保留任务 ID。不要**静默**改跑脚本或切到其他服务——“静默”指不告知；用户知情并要求时可走降级链路，但必须标注未验证工具层。只有用户明确要求使用独立 CLI/其他产品时才采用其指定路线，并说明它没有本插件的会话进度同步。

### 本机 Turbo 参数真值（一眼表）

**术语**：
- “本机 / 本机 MLX 模式”指插件 `mode=local`（Apple Silicon、MFLUX、Turbo 权重）；“远程模式”指 `mode=remote`，**包括 GPU 就在同一台电脑上的情况**（Windows 同机部署也走远程模式）。
- `edit` = `reference_mode="edit"`（原生参考编辑：参考图送进视觉条件，从纯噪声采样）；`variation` = 默认变体（`source_image_id` + `change_strength`，部分去噪）；CFG = 负向词与 `guidance` 起作用的机制，本机 Turbo 没有。
- **图库** = 已生成的作品（磁盘 `<localMfluxDirectory>/images/<任务ID>/`）。说「图库里的图」指生成结果。
- **资源库** = 导入的输入（磁盘 `<localMfluxDirectory>/assets/images/` 与 `loras/`）：参考图、控制图、蒙版、LoRA。说「资源库里的图」指拿去当输入的素材。
- **素材** = 泛指某张具体的输入图片，通常是资源库里的某张参考图。讲「这个主体的素材」时指它全部参考图。
- **资源** = `qwen_image_resources` 返回的条目统称，包含图片类（source/control/mask/image）与 LoRA。需要区分时写明是「图片资源」还是「LoRA 资源」。
- **创作页** = 插件面板里的出图页；「图像工坊」是插件显示名。
- 判别口诀：**生成出来的叫图库，拿去当输入的叫资源库；一张具体的图叫素材，工具列出的条目叫资源。**

工具 schema 的范围比下表宽，**能提交不等于能用**；本机一律以「本机」列为准。

| 项 | 本机（Apple Silicon MLX · Turbo） | 远程质量档 / 基础权重 |
|---|---|---|
| steps | 8，不要改（调高只放大量化噪声，皮肤出现发霉感） | 可自选 |
| guidance | 只能是 1，其他值被后端拒绝 | 1–10 |
| negative_prompt | 不传（被拒绝）；把要避免的内容写成正面描述 | 可用，只传负向词会把 guidance 抬到 2.5 |
| image_mode | 不传（被拒绝） | `turbo` / `quality` |
| 尺寸 | 默认 896×1216（纯文生图）；32 的倍数；总像素 ≤ 约 6.5MP（2560²），2720² 起解码显存不足；**多图 edit（2–3 图）在 24GB 下 `896×1216` 易大 swap 超时，3 图不可用，先用 `448×608` 或 `512×768` 验证** | schema 256–4096 |
| text_encoder | 默认 `full`；`small` 只用于英文快速试稿；edit / ControlNet / 蒙版强制 `full` | — |
| 队列 | 单 worker 串行，容量 100 | 网关自己的队列 |
| 原生编辑 `edit` | linear、32 倍数、1 张用 `source_image_id` / 2–8 张用 `source_image_ids`、不与 change_strength / 蒙版 / ControlNet 混用 | 同 |

### 提示词写法

<!-- rule: prompt-natural-language -->
**自然语言，不堆关键词。** 按「视觉导演会问什么」写：主体 → 长什么样 → 在哪 → 机位构图 → 光 → 编辑时写**什么必须保持**。

<!-- rule: prompt-no-quality-magic -->
**禁止质量咒语。** `masterpiece`、`best quality`、`8k`、`highly detailed` **不提升质量，反而干扰理解**；要质感写可见特征。

<!-- rule: prompt-positive-phrasing -->
**否定式改肯定式。** 负向词被拒绝，场景/背景/UI 干扰用负面措辞同样把干扰拉回注意力：`no text on the wall` → `a plain unmarked white wall`（不要写 `ignore UI`、`no watermark`）。唯一特例是 `qwen-image-craft` 里经本机实测的身形反差锚点（与内置 `ROLE_TEMPLATE.body` 一致），不要泛用到背景或界面排除。

<!-- rule: prompt-one-change-per-image -->
**一次只改一个变量。** 同时改姿势+场景+道具+光线会让脸和骨架崩。多图序列用**三段式**（固定块逐字复制/可变块/约束块）：`short black bob` 与 `chin-length dark hair` 对人同义、对模型是两条指令，会致角色漂移。样例见 [workflow 提示词节](../../docs/recipes/workflow-routing-v1.md)。需要改文字/换招牌/加具体道具时走 `qwen-image-refs` 的「两趟编辑（先删后加）」；多格漫画角色与换脸则严禁链式（见 `qwen-image-comic` 与 `qwen-image-craft`）。

<!-- rule: prompt-composition-by-mechanism -->
**构图靠机制，不靠堆词。** 全身入画与机位由 `mva-angles@0.6`、画幅、`images[0]` 的构图基底决定（无 mva 时单图 edit 只出半身特写，需以 `<mva> full body view.` 开头）；画幅不够就换宽画幅（如 9:16 `768×1376`），不是加词。prompt 最多留原句 `Full body in frame head to toe.`，**禁止自造「相机后退」「脚下留地板」这类机位细节**。

<!-- rule: no-borrowed-half-sentence -->
**不许从配方里抽半句跨场景复用**：配方句常把构图与布景捆在一起，抽半句会把原布景带进来。细节与实测见 [workflow 路线一](../../docs/recipes/workflow-routing-v1.md)。

### 按意图选工作流

**一行就是一条完整配方，照做，不要再去全表里挑。** 命令骨架与验收见 [生图工作流路由](../../docs/recipes/workflow-routing-v1.md)。

**前提**：下表 LoRA 是作者本机资源库的，**不随插件分发**。用前先 `qwen_image_resources`（或 `qwen_image_plan(action="resources")`，带每个 LoRA 的说明文件）确认存在；缺了就明说缺什么、让用户提供或换方案，不编造路径、不拿别的 LoRA 顶替。

**主方案三件** = `mva@0.6 + vnccs@0.5 + consistency@0.5`。其中 `mva` 会把构图拉成全身；需要近景或半身（含漫画里的近景格）时去掉 `mva`，只留另外两件或不用 LoRA。

| 意图 | 模式 | LoRA 组合（照抄） | prompt 要点 |
|---|---|---|---|
| 指定姿势（含极端）+ 脸要像 | `edit` | mva@0.6 + vnccs@0.5 + consistency@0.5 | 以 `<mva> full body view.` 开头；姿势写关节/支撑面/手位/机位 |
| 1:1 复刻现成照片姿态 | `controlnet` | **无 LoRA** | 黑底彩色 OpenPose 骨架 @0.5；身份必丢 |
| 只要脸像，姿势随意 | `edit` | **无 LoRA** | 身份分 0.531（ArcFace 余弦，作者本机评测，只作相对参考，不同批次素材的分数不能横比）；脸图裁到只剩脸 |
| 纯文生图 / 场景 / 物件 / 海报 | txt2img | **无 LoRA** | 五层骨架：媒介→结构→主体→环境与光→技术参数 |
| 要皮肤质感 / 雀斑毛孔（不锁身份） | txt2img | turbo8@0.5 + anything2real@0.3 | =「纪实真实」预设 |
| 要产品/建筑/杂志硬照质感 | txt2img | turbo8@0.3 + photo-aesthetics@0.5 | =「商业锐利」预设 |
| 要平滑干净的网红脸 | txt2img | turbo8@0.5 + casual-phone@0.5 | **必须加触发词 `lbxstyle`** |
| 风格化（黏土 / 动漫 / 插画） | txt2img | 单个风格 LoRA（如 clay-style 1.0） | 不叠加任何其他 LoRA |
| 换装（要保脸） | `edit` | **无 LoRA** | 文字写裤型/贴合/垂坠，**不喂服装图**（喂图会稀释身份） |
| 换机位 | `edit` | anyangle@0.9 | prompt 写机位；机位跟随弱需文字配合 |
| 想精确还原服装或身材细节 | txt2img 或 `edit` | 主方案三件或全无 | 先试写进提示词（喂图会稀释身份）；必须还原某件具体服装时才走下一行 |
| 改背景 / 道具（不动人） | 局部重绘：`source_image_id` + `mask_image_id`（走 ControlNet-Union 变体，需 Union 权重；不必另传控制图） | 无 LoRA | 白色重画、黑色保留；无身份参考，会破坏身份，绝不重绘人脸 |
| 多参考图合成（脸图+身材图+服装图都要喂） | `edit` | mva@0.6 + vnccs@0.5 | 无姿势图时脸图第一；有姿势图时姿势图第一；每张图先裁掉无关配饰和背景（防止参考图里的无关物件被带进结果）；**本机 24GB：3 图不可用、2 图先用 `448×608`/`512×768`**，三张都要时先减图（服装改文字描述） |
| **「用某个人」/ 固定角色反复出图** | `edit`（cast） | 分组自带或主方案三件 | **`cast="名字"`**，不要手拼 ID（**例外**：分组里有成员不合规、已裁剪并重新导入换了新 ID 时，cast 展不开新 ID，必须改用 `source_image_ids` 手拼，见「分组」节与 `qwen-image-cast`）；角色桶决定图序与句式 |
| 三视图锁身份 + 身材（未实测） | `edit` | **无 LoRA** | `<image1>`/`<image2>`/`<image3>` = 正/侧/背；2–8 张；不能配 ControlNet/蒙版；细节见 `qwen-image-craft` |
| 写实随拍感人像（不锁身份，**Turbo 未实测**） | txt2img | lenovo@0.7；东亚女性可加 niceasians@0.6，其他女性人像换 nicegirls@0.6 | 作者权重来自基础模型，先快稿试 |
| 照片曝光不均要修正（未实测） | `edit` | natural-exposure@0.8 | prompt 用触发句 `Transform the image with balanced neutral exposure` |
| 分镜里的下一个镜头 / 场景推进（未实测） | `edit` | next-scene@0.7 | 以 `Next Scene:` 开头先写运镜；静态人像不适用，角色格仍按 `qwen-image-comic` |
| 角色设定三视图 | txt2img | character-sheet@0.8（可加 mva@0.6） | 英文 `character reference sheet…`；只用于先出设定图 |
| 要验证生成结果 | — | — | 先目视排除明显失败，再用 `qwen_image_score`；量化评测见 `qwen-image-craft` |

**选择规则**：标「实测」以外的行和表外需求都要在方案 reason 里写「未实测，先快稿」。表里没有的意图先按「要不要锁身份」二分——要锁身份就必须走 `edit` 且不加风格 LoRA；不锁身份才按 LoRA 说明挑，最多 2 个、权重用说明里的推荐值。**不要凭文件名自创组合**。**喂的图越多，身份越被稀释**：要保脸，服装优先用文字描述，只有必须还原某件具体服装时才喂服装图。

**姿势硬规则（容易踩）**：用 `edit` 保持姿势时，**姿势图必须放 `source_image_ids` 第一位，且 prompt 必须写一句具体姿势文字**（例如「跪在地上，右手扶头，左手放在左大腿上」）。只写「follow `<image1>`」「按 `<image1>` 的姿势」这类话**会退回默认站姿**——同 seed 对照：无姿势文字出站姿，补上具体姿势文字后跪姿完整复现。图序对但姿势丢了，先查这句文字有没有写。

<!-- rule: pose-text-matches-skeleton -->
**姿势文字必须与骨架图一致，不能凭想当然写**：文字和图冲突时文字赢。一次实测里骨架图是「坐在地上、双腿侧叠、左手撑地」，prompt 却写了「站立、双臂自然下垂」，同时还留着 `Pose exactly as <image1>`，结果出了站姿。做法：

1. **先读骨架图**，用一两句写下实际关节与支撑面（坐/跪/躺/蹲、哪只手撑地、腿怎么叠）。
2. **不要同时写「跟随 <image1>」和一句矛盾的文字**。
3. 要站姿就别拿坐姿骨架图占 `<image1>`——换掉图，或干脆不用 pose。

**姿势与身材互相牵制**：坐姿/跪姿下纵向比例不可比，别用站姿的比例指标去判坐姿图。

### 读图补提示词（agent 的职责，不是可选）
<!-- rule: read-images -->
**任何要看图的场景（出图前、确认素材、检查结果）都必须自己读图**，把“这张图里实际是什么”写进 prompt，不能写“这类图通常是什么”：泛化描述会压过参考图，比不写更糟；也不能指望分组里存模板。

- **不要说自己看不见**：刚生成的图直接看附件；其他图**调 `qwen_image_inspect` 拿可读副本再读**，不要自己拼 mkdir/cp 或先试直读。直读报 `private Bot` 是 `read_image` 拦了越界路径（`danger-full-access` 也一样），不是图坏了。
- **报 `does not declare image input` / `IMAGE_UNSUPPORTED_MODEL` 时先按上一条调 `qwen_image_inspect` 重试**：它只说明宿主没声明图片输入，不等于模型看不了。仍失败就如实报错并请用户决定（换模型，或由用户文字讲图）。
- **两条禁令**：不要自行断言「我是文本模型、无法解析图片」（可能只是配置没声明），也不要假装已看到内容；只看到一部分就只描述看到的。
- 实在拿不到内容就问用户或把该成员从本次出图排除，**不要编**。
- 具体做法（取图路径、六个 role 的“错误写法 vs 如实写法”对照表、UI 覆盖层处理、裁脸）在 `qwen-image-refs` 技能；**只要要看图（参考图、素材确认、结果检查）就先加载它**。

<!-- rule: role-fit-by-content-not-size -->
**role 适配看画面，不看尺寸。** 脸占比、朝向、特写还是全身决定用途，`width×height` 只是线索；带 UI 的截图当 face 要裁到只剩脸（见 `qwen-image-refs`）。只按尺寸套规则会误报成「必须先补特写」。

**三条通用铁律**：① **文本编码器默认 `full`（完整 Qwen3-VL-8B）**。只有同时满足「快速试稿 + 英文提示词 + 画面里不需要文字或数字 + 不是原生参考编辑/结构控制」才显式传 `text_encoder="small"`（Qwen3.5-0.8B + text-fusion，峰值约省 5GB、更快）；`small` **只对英文可靠**，数字会渲染错、细节明显下降，中文提示词与要交付的定稿一律 `full`。② 除主方案三件与表内成对组合外，任何附加 LoRA 都稀释身份，要别的效果就另起任务；纯文生图不加 LoRA，直接用默认 Turbo 权重 + 8 步；`lora_paths` 与 `lora_scales` 一一对应（工具省略权重时默认 `1.0`，面板默认 `0.8`，不要漏传；切换 LoRA 或 `text_encoder` 会重载模型）。③ 参考图串味靠裁不靠提示词，提高分辨率完全无效。

**验证的执行边界**：日常单张先目视 + `qwen_image_score` 看 flags；要 A/B、量化结论或核对身份/姿势/比例时才加载 `qwen-image-craft`。极端姿势与审美以目视为主。命中 `heavy-grain` / `texture-overload` 用 `qwen_image_reroll` 重投（同 prompt、seed+1，原图保留）。

**要指定姿势/角度、身形比例、ControlNet 骨架或三视图 → `qwen-image-craft`；漫画/分格叙事 → `qwen-image-comic`**（两者实测与未验证边界均已逐条标注）。

## 搜索参考图 → 导入 → 图生图
<!-- rule: import-flow -->
用户要求“上网找参考图并生成”时：用会话搜索取真实图片直链 → `qwen_image_import(url=…, kind="source")` → 确认 `reference_edit.supported` 后用 `reference_mode="edit"` 出图。不把网页或编造网址当图片，导入失败不偷跑下载器。完整步骤在 `qwen-image-refs`。

## 预设、资源、批量与评分
<!-- rule: manage-skill-pointer -->
**这些是低频操作，细节在 `qwen-image-manage`**：预设保存/加载、LoRA 与蒙版资源选择、远程同步与进度、批量提交与队列、图库检索、客观评分。出图前仍要先用 `qwen_image_resources` 确认资源真实存在。

## 方案与确认
<!-- rule: plan-confirm -->
用户要的是“说出想要的图 → 你按当前环境推荐 → 用户确认 → 出图”。插件设置「Agent 生图前确认」（`agentConfirm`，默认 `advanced`）决定哪些调用要用户点头。

**推荐流程**：
1. `qwen_image_plan(action="resources")`：一次拿到每个 LoRA 的说明（用途、触发词、推荐权重、验证过的模式、冲突）、内置组合和 `environment`（本机/远程、原生编辑是否可用、尺寸档、耗时、限制）。
2. 先按上面「按意图选工作流」表选路线；表里没有的需求，按 LoRA 说明的 `use_cases`/`description` 挑。
3. **什么时候上网找更好的方案**：库里没有匹配用途的 LoRA；用户点名某种风格/效果（如“吉卜力”“胶片”“3D 盲盒”）而库里做不到；库里匹配的只有标着“不推荐/未实测”的；或用户问“有没有更好的”。纯场景、物件、海报这类底模就够的需求**不要搜**。做法：用会话的网页搜索查 `Qwen-Image-2.1 LoRA <效果英文关键词>`，最多 3 次，优先 Hugging Face、Civitai、ModelScope；打开模型卡核对四项——基底是 **Qwen-Image-2.1**（2509/2512/Edit 旧版、Flux、SDXL 都不兼容）、有 `.safetensors`、写了推荐权重和触发词、有示例图或下载量。比库里方案更好的，作为一套方案提出：该选项的 `download` 写 name、url（.safetensors 文件地址）、page、why，`lora_paths` 先不放它；同时保留一套只用现有资源的方案。没有会话搜索工具就跳过这步并告诉用户。
4. `qwen_image_plan(action="propose")` 给 1–3 套完整方案：推荐的放第一，LoRA 可选时附一套不用 LoRA 的对照；每套写 `label` 和一句 `reason`（为什么适合、按 `environment.timing` 估的大概耗时、是否实测过）。未实测的 LoRA 用快稿档尺寸。提出后本轮自动结束，等用户选。
5. 用户选了带 `download` 的方案：`qwen_image_import(kind="lora", url=…, source_page=…, notes={模型卡写明的用途、触发词、权重})`（宿主弹下载确认），再把返回的 `path` 和推荐权重加进这套方案的设置，直接调用 `qwen_generate_image`（宿主再弹一次确认）。下载失败（要登录、网络不通）就请用户在浏览器下载后给你本机路径。

**直接出图**：意图表写「无 LoRA」且库里也没有明显更合适的资源（纯场景、物件、海报、只要脸像的 edit 单图）时，直接调用 `qwen_generate_image`，不要先反问参数，也不要用一段文字代替图片交付。设置为 `always` 时宿主会弹确认框，照常调用即可。

**确认之后**：
- 用户在方案卡片点「用这个方案」，或在高级设置点「确认方案并完成」：调用 `qwen_generate_image(plan_id=…)`（多选项时加 `option`），**不要再传其他参数**，也不要把设置手抄回来。
- 用户用文字回复（“用 A”“B 但权重低一点”）：选定不改就 `qwen_generate_image(plan_id, option)`，宿主会弹一次确认框；要改就重新 `propose`。
- 用户说「按面板设置出图」：`qwen_image_plan(action="from_panel")` 取面板设置，原样传给 `qwen_generate_image`；用户想在面板细调你的方案时用 `action="to_panel"`。
- 你**不能自己确认方案**，也不要用 curl、脚本或直接 HTTP 请求去点确认；用户拒绝时 `action="cancel"`。用户说「直接出、不用问」时纯文生图照办，高级设置仍按设置项确认。
- 方案检查报错就按错误修正后重新 propose，不要换参数凑一个能跑的组合；警告（没有说明、权重超出推荐范围、缺触发词、模式未验证）要修正，或在 reason 里如实告诉用户。查到的 LoRA 用途用 `action="lora_notes"` 写回说明，下次直接用。

**例外**：多格序列、成批或长耗时任务要先对齐范围，按对应技能（如 `qwen-image-comic`）先访谈或估时，不受“不要先反问”约束；成批提交带高级设置时 `qwen_image_batch` 会整体弹一次确认。只有这几种情况不生成：用户明确只想讨论方案或只要提示词文字；只想配置/保存预设；只是检索已有图片。

## 一次创作

1. 根据用户约束组成完整目标描述：主体、环境、构图、风格、光线及需逐字呈现的文字，不添加无关主体或风格；关键缺失信息无法合理推断时再追问。**语言**：画面描述用用户的语言（`text_encoder=full` 支持中文）；role 固定句式、锚点句和 `<imageN>` 引用保持英文；`small` 编码器只能用英文。
2. 调用 `qwen_generate_image`。**画面比例必选**，七个比例来自权重包 README 的官方 `aspect_ratios`，每个比例三档：快稿 / 中档 / 官方。默认 3:4 中档 896×1216。官方档为 1:1 2048×2048、4:3 2400×1792、3:4 1792×2400、3:2 2528×1696、2:3 1696×2528、16:9 2752×1536、9:16 1536×2752（均约 4.2–4.3MP）。这些数是按 **32 像素对齐**的近似值（16:9 实为 43:24），别改成数学精确比例；三档都保持 32 的倍数，因为原生参考编辑硬性要求 32 倍数。
3. **尺寸边界**：schema 放行到 4096 不等于能出图——总像素别超 `2560²` 的量，`2720²` 起在 VAE 解码处失败、白烧约 45 分钟；步数用 8，要更多细节走 LoRA 与分辨率。耗时表见 [workflow 路线四](../../docs/recipes/workflow-routing-v1.md)。
4. 工具执行期间，对话和左侧「图像」显示任务状态；本机和配套 Qwen 网关提供真实采样步数；普通远程 Images API 只能显示处理状态。不要编造百分比、耗时或实时半成品图片。
5. 成功后直接呈现工具图片附件，保留完整任务 ID 供后续迭代。无需再查找、复制、导入图片，也不要把附件 JSON 或宿主本机路径手写成 Markdown 图片链接（含空格路径会失效）。图库开启隐私模式时，未收藏结果进入隐私图库；对话中的图片与进度照常显示。

## 继续调整

- 重新构图或按新描述重画：使用完整 prompt，不传 `source_image_id`。
- 沿用上张图生成变体：传工具返回的 32 位任务 ID 为 `source_image_id`，配合 `change_strength`。默认 0.45；较低值更接近原图，较高值变化更大。描述完整目标，保留用户要求不变的主体和构图。
- **选模式（改图前必判）**：变化幅度小的变体用 `source_image_id` + `change_strength`（不保证换画风或精准局部编辑）；按指令改图/换画风用 `reference_mode="edit"`（须 `reference_edit.supported=true`，32 倍数，不与 `change_strength`/蒙版/ControlNet 混用，不支持时说明返回的 `reason`，不自动换后端）；局部重绘用 `source_image_id` + `mask_image_id`（白重画、黑保留，保持原图尺寸才保留原像素）；结构控制用 `controlnet_image_id`（本机 MLX 带原图必须有蒙版，且执行端要有 Union 权重；不确定权重是否已下载时先小图试，失败就如实报告缺什么，不自动下载、不改用别的路径）。**edit、控制与蒙版只能配 linear 调度器**。
- 不要把“改提示词重画”说成参考编辑，也不编造任务 ID，不传文件路径或附件哈希充当 ID。
- 多轮“继续改这张”使用指代对应的结果；多个同等可能的版本才追问。固定尺寸、种子等参数有助于比较，但不保证不同运行环境逐像素一致。

## 查询与取回：qwen_image_status

收到提交回执或错误里的任务 ID 后，需要查进度、恢复结果或用户问“画好了吗/图在哪”时，调用 `qwen_image_status(id)`。它只读取任务；完成时直接返回同一张图的附件，不启动模型、不重新生成、不搜索文件。

- 任务仍在排队/加载/生成/保存：报告工具返回的状态，让现有进度卡片继续更新。不要紧密循环轮询，也不再提交同一请求。
- 任务已完成：直接展示返回图片；恢复结果不会创建第二张图库作品。
- 任务失败或已取消：说明具体错误；更正参数或明确重试前不自动再生一张。
- 任务不存在或已在回收站：说明状态，让用户在图库中核对；不要自行新建目录、改 job.json 或把独立脚本产物冒充原任务。
- 等待超时、网络中断或取消等待不等于取消后台生成。先查询已接受任务，避免重复开跑。

若一次变体没有达到画风要求，不用几乎相同参数连续抽卡、臆断“提示词未传”或自行升级调参。最多做一次有依据的调整；需要改模式或超出用户明确参数时先说明。只有核对任务请求、工作流条件连接与对照结果后才能判定接口缺陷。

## 默认路线：先文生图，再参考图

不要把所有需求都做成参考编辑。默认先用 `qwen_generate_image` 文生图探索姿势、构图、服装；只有以下情况才用参考图：

- 要指定某个人物的脸/身份
- 要把一件指定服装穿到人物身上（人物 + 服装两图）
- 要保留指定场景/机位做局部修改

参考编辑可能继承原图构图与不需要的细节；应检查真实结果。

## 多图参考：source_image_ids

Qwen 2.1 原生支持多图编辑，**本机与配套远程网关都可用**。

<!-- rule: single-vs-multi-reference -->
**张数决定用哪个参数**：只参考 **1 张**用 `source_image_id`（单数，配 `reference_mode="edit"` 走原生单图编辑）；**2–8 张**才用 `source_image_ids`（复数）。下面的 2–8 是**复数参数自身**的范围，不是参考图的门槛——手上只有一张图时走单数路径，不要因为凑不够 2 张就放弃参考或改用手输描述。两个参数互斥，同时传会报错。

`qwen_generate_image` 传：
- `reference_mode: "edit"`
- `source_image_ids: [id1, id2, …]`（**2–8 张**已导入图片。mflux 自身上限是 10，但插件参数层限制为 8，超了直接报错；**只有 1 张时改用 `source_image_id`，不要塞进数组**）
- prompt 里用 `<image1>`、`<image2>` 明确指代，例如：
  「保持 <image1> 的人物身份和脸，换成 <image2> 的服装；姿势与机位沿用 <image1>。」

**引用格式**：mflux 会按顺序给每张图自动加 `<image1>`…`<imageN>` 前缀 token。必须写带尖括号、**不带空格**的 `<image1>`；写成 `image 1` 只是普通文字，多图时容易指错。

不要同时传 `source_image_id`、`change_strength`、`mask_image_id` 或 `controlnet_image_id`——`edit` 与结构控制/蒙版从参数层就互斥；想控姿势请把姿势图作为多图之一喂进来，不要在 edit 上叠加 ControlNet。

**本机实现**：`source_image_ids[0]` 存为 `reference.png`，其余为 `reference_1.png`…`reference_N.png`，加载时全部作为 `image_paths` 传给 `QwenImage21Edit`，不会偷偷退化成单图。创作页与预设已支持多图：第一张是主图，其余作为附加参考；导出预设会清空本机 ID，导入时按资源指纹重挂。

通用多图操作示例见 [多图编辑](../../docs/recipes/garment-swap-v1.md)。不同参考图可能互相影响；先明确每张图负责的主体、物品或风格，并检查输出，不承诺固定成功率。参考图宽高比不同时可能中心裁切，注意边缘内容。

## 分组：一个主体一套素材（qwen_image_cast）
<!-- rule: cast-template-boundary -->
用户说“用某个角色/某某的图”时，用 `cast="名字"` 出图，**不要手拼 ID**。分组把同一角色的脸、身材、穿搭、场景按 `role`（pose/face/body/outfit/scene/style，闭集）分桶，`tags` 只给人检索、不进提示词；图序固定 `pose → face → body → outfit → scene → style`，姿势必须在 `<image1>`。

**唯一例外：成员不合规时 cast 不够用，必须手拼。** `cast` 只展分组里存的静态 ID，**不能给素材做背书**——分组里躺着带界面叠加层的截图，不因为它在分组里就变合规。若某成员按 `qwen-image-refs` 的硬门禁被裁剪并 `qwen_image_import` 换了新 ID，新 ID 不在分组里，cast 展不出来，此时按 `resolve` 的顺序改用 `source_image_ids=[POSE_ID, 新脸ID, BODY_ID]` 手拼，`<imageN>` 自己数对。裁剪前**不要**先出一张看看。判定与写法见 `qwen-image-cast` 的「分组素材不合规怎么办」节。

**不要把具体的身形/衣着/姿势描述写进分组模板**：分组只负责“取哪几张图 + 用什么句式框住它们”，具体内容由 agent 每次读图后现写进 `prompt` 参数；prompt 里用 `{{face}}`/`{{body}}` 占位符，不写死 `<imageN>`。跨分组按角色拼要写 `cast="B:face"` + `extra="A:body|pose"`，直接 `cast=A extra=B` 会让 A 先占满每个角色。建组、改组、`resolve` 先看再生成、体检与面板操作等详解在 `qwen-image-cast`，**用到分组时先加载它**。

三视图锁身份的起步配置见 `qwen-image-craft`。
