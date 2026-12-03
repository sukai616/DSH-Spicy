---
name: qwen-image
description: DSH 图像工作区：远程 Turbo 快速文生图用 image_mode=turbo，生图优先 qwen_generate_image，同步对话进度与图库；原生参考编辑用 reference_mode=edit；qwen_image_import 导入网址/本机文件/对话参考图，qwen_image_resources 查资源，qwen_image_presets 配置和保存整套预设，qwen_image_connection 实时切换本机/远程并设置空闲卸载；qwen_image_jobs 批量查队列、qwen_image_cancel 取消任务、qwen_image_gallery 只读检索图库、qwen_image_batch 批量提交、qwen_image_import_many 批量导入、qwen_image_export 复制导出、qwen_image_score 本地客观评分、qwen_image_reroll 按标记重投、`source_image_ids` 多图编辑。不改跑独立脚本。
whenToUse: 用户表达任何生图意图（画一张、生成、配图、做成海报、改成某风格、换背景、换装、指定姿势等）时加载并**直接出图**，参数只从插件真实资源与官方预设里选；也用于导入参考图或 LoRA、参考变体、局部重绘、配置 LoRA/控制图/蒙版/采样、保存或加载图像预设、切换本机或远程生图、调整空闲卸载时间、批量提交或导入、批量查任务/取消任务、按提示词或种子检索图库、导出任务文件、查询资源或已有结果。只有用户明确只要提示词文字、只讨论方案、或只想检索已有图片时不生成。
---

# 图像：生成与任务恢复

> **本文是判断正本**：意图分流、LoRA 组合、模型参数真值（步数 / guidance / text_encoder / 尺寸规则）都以这里为准。
> 命令骨架、完整实测数据、失败模式与验收步骤在 [`docs/recipes/workflow-routing-v1.md`](../../docs/recipes/workflow-routing-v1.md)，本文不复制。
> **改组合先改这里**，再去 workflow 更新对应路线；两边都写一遍就会漂移（已经发生过两次）。

## 执行路由

### 「快速验证」是什么意思

用户说「快速验证 / 先跑一张 / 试试图」时，指的是**用最小成本把真实链路跑通一次**，不是「随便写一个 prompt 交差」。最小成本体现在：

- 尺寸：中档 `896×1216`（默认），不要用官方大档
- 步数：8，不改
- 张数：1 张，不 batch
- **不省**：读图、姿势文字、必需的身份/身材锚点——这些是正确率的前提，省了就变成"验证出一张废图"，成本更高

所以快速验证的流程是：读图 → 写准 prompt → 出 1 张中档 → 报告结果与偏差。**不包括**：跳过读图、用通用站姿顶替、猜一个场景了事。

### 先确认工具在不在（每次会话第一次出图前必做）

**DSH 的工具列表在会话创建时固定**。插件安装/升级、profile 重装、代码改动后再重启，**已经打开的会话仍拿旧工具表**——表现为：插件包里有工具、`/api/qwen-studio/*` 返回 200、分组数据正常，但当前会话调不到 `qwen_generate_image`。

判断顺序（不要凭感觉断言"环境问题"）：

1. 看本会话工具清单里有没有 `qwen_generate_image` / `qwen_image_cast`。
2. **没有**就探一次插件是否真的载入：`curl -s -o /dev/null -w "%{http_code}" http://127.0.0.1:<GUI端口>/api/qwen-studio/state`。
   - 200 → 插件在跑，**这个会话的工具表是旧的**。
   - 非 200 / 连不上 → 插件没载入，先修加载。
3. 分情况处理，并**明确告诉用户是哪种**：

| 情况 | 正确做法 |
|---|---|
| 工具在 | 直接用。不要为了"绕开"而自己拼载荷 |
| 工具不在、插件在跑 | 说明「本会话未注册工具，需新建会话」，**问用户是否继续**。不要用脚本冒充工具调用 |
| 工具不在、用户要求先跑通 | 走一次性的等价链路（见下），但必须**在结果里写明这是降级路径、未验证工具层** |
| 插件没载入 | 报实际错误，按 AGENTS.md 的部署步骤修 |

**降级链路（仅当用户明确要求时）**：`expandCastArgs` → `generationPayload` → `POST 127.0.0.1:19388/v1/jobs`（需 `Bearer` + `state/api-key`），并手动起 `backend/server.py`。这条链路**跳过**了工具层的参数校验、进度卡片、附件回传和图库入库，报告里必须标注，不能当作"工具已验证"。

用户要出图时，使用已注册的 `qwen_generate_image`。它统一管理任务、按需启动、会话进度、图片附件与图库；提示词类技能负责画面描述，执行仍走此工具。若本技能正文已经完整注入，不重复加载。

- 用户说“用 Turbo 快速打样”时，调用 `qwen_generate_image(prompt=完整画面描述, image_mode="turbo")`。该档加载 Qwen 2.1 Turbo 权重，固定 8 步，适用远程纯文生图。用户要求质量档时传 `image_mode="quality"`。省略档位沿用插件设置；单独改步数不会切换模型。
- 常规生图、参考变体、负向提示词、CFG 与支持的调度器，优先用工具当前公布的参数。
- 不用终端、Python/MFLUX CLI、旧生图工具、直接 HTTP 请求或手写图库文件代替插件；不用安装软件、修改插件、运行补丁或手动启动服务。
- 工具缺失、参数未支持或失败时，如实说明具体情况，保留任务 ID。不要**静默**改跑脚本或切到其他服务——「静默」指不告知；用户知情并要求先跑通时可以走降级链路，但必须标注未验证工具层。只有用户明确要求使用独立 CLI/其他产品时才采用其指定路线，并说明它不具备本插件完整的会话进度同步。
- 以当前工具 schema 为准。MFLUX 库、独立脚本或其他技能里写过的能力，不代表当前插件已接入。网址、本机文件和会话图片附件先用 qwen_image_import 导入。参考变体与原生参考编辑是两种模式，不把强度式图生图承诺为指令编辑。原生编辑支持兼容 MFLUX 的完整视觉模型和更新后的远程 Qwen 网关，不能承诺任意局部像素精确保留。LoRA、图库控制图与蒙版按下节的限制使用。
- 仅要求提示词、解释原理、讨论画面或找已有图片时，不提交生图任务。

### 按意图选工作流

**先在这里定位：一行就是一条完整配方，LoRA、强度、触发词都写死了，照做，不要再去全表里挑。** 命令骨架与验收见 [生图工作流路由](../../docs/recipes/workflow-routing-v1.md)。

| 意图 | 模式 | LoRA 组合（照抄） | prompt 要点 |
|---|---|---|---|
| 指定姿势（含极端）+ 脸要像 | `edit` | mva@0.6 + vnccs@0.5 + consistency@0.5 | 以 `<mva> full body view.` 开头；姿势写关节/支撑面/手位/机位 |
| 1:1 复刻现成照片姿态 | `controlnet` | **无 LoRA** | 黑底彩色 OpenPose 骨架 @0.5；身份必丢 |
| 只要脸像，姿势随意 | `edit` | **无 LoRA** | 身份 0.531，是最高分；脸图裁到只剩脸 |
| 纯文生图 / 场景 / 物件 / 海报 | txt2img | **无 LoRA** | 五层骨架：媒介→结构→主体→环境与光→技术参数 |
| 要皮肤质感 / 雀斑毛孔（不锁身份） | txt2img | turbo8@0.5 + anything2real@0.3 | =「纪实真实」预设 |
| 要产品/建筑/杂志硬照质感 | txt2img | turbo8@0.3 + photo-aesthetics@0.5 | =「商业锐利」预设 |
| 要平滑干净的网红脸 | txt2img | turbo8@0.5 + casual-phone@0.5 | **必须加触发词 `lbxstyle`** |
| 风格化（黏土 / 动漫 / 插画） | txt2img | 单个风格 LoRA（如 clay-style 1.0） | 不叠加任何其他 LoRA |
| 换装 | `edit` | **无 LoRA** | 文字写裤型/贴合/垂坠，不喂服装图 |
| 换机位 | `edit` | anyangle@0.9 | prompt 写机位；机位跟随弱需文字配合 |
| 精确服装 / 身材 | txt2img 或 `edit` | 主方案三件或全无 | 写进提示词，喂图会稀释身份 |
| 改背景 / 道具（不动人） | `controlnet` + mask | 无 LoRA | 破坏身份，绝不重绘人脸 |
| 多参考图（脸+身材+服装） | `edit` | mva@0.6 + vnccs@0.5 | 无姿势图时脸图第一；有姿势图时姿势图第一，三图全脱敏 |
| 偷窥/连戏序列（身份+身材） | `edit` | mva@0.6 + vnccs@0.5 + consistency@0.5 | 一步一张；脸+身双参；写清机位与「不知被看」；见下节 |
| **「用某个人」/ 固定角色反复出图** | `edit`（cast） | 分组自带或主方案三件 | **`cast="名字"`**，不要手拼 ID；角色桶决定图序与句式，见「分组」节 |
| 三视图锁身份 + 身材（未实测） | `edit` | **无 LoRA** | `<image1>`/`<image2>`/`<image3>` = 正/侧/背；2–8 张；不能配 CN/蒙版；见「三视图」节 |
| 要验证生成结果 | — | — | 先目视排除明显失败，再跑 `eval_std.py` |

**选择规则**：表里没有的意图，按「要不要锁身份」二分——要锁身份就必须走 `edit` 且不加风格 LoRA；不锁身份才用风格类。**不要自创组合**。

**姿势硬规则（容易踩）**：用 `edit` 保持姿势时，**姿势图必须放 `source_image_ids` 第一位，且 prompt 必须写一句具体姿势文字**（例如「跪在地上，右手扶头，左手放在左大腿上」）。只写「follow `<image1>`」「按 `<image1>` 的姿势」这类话**会退回默认站姿**——2026-12-02 本机 small 档同 seed 对照：无姿势文字→站姿，补姿势文字→跪姿（右手扶头、左手放腿）完全复现。图序对但姿势丢了，先查这句文字有没有写。

**姿势文字必须与骨架图一致，不能凭想当然写（2026-12-03 实测踩坑）**：那次骨架图是「坐在地上、双腿侧叠、左手撑地」，我却在 prompt 里写了 `She stands upright facing the camera, arms relaxed at her sides`，同时保留了 `Pose exactly as <image1>`。结果生成**站姿**——文字压过了图。所以：

1. **先读骨架图**，用一两句写下实际关节与支撑面（坐/跪/躺/蹲、哪只手撑地、腿怎么叠）。
2. **不要同时写「跟随 <image1>」和一句矛盾的文字**。二者冲突时文字赢。
3. 要站姿就别拿坐姿骨架图占 `<image1>`——换掉图，或干脆不用 pose。

**姿势与身材互相牵制**：坐姿/跪姿下纵向比例不可比，别用站姿的比例指标去判坐姿图。

### 读图补提示词（agent 的职责，不是可选）

参考素材经常不是「干净的人像」：抖音/小红书截图带搜索框、点赞数、定位、作者名；对镜自拍的脸被手机挡住；穿搭图的「身材」其实只有半身。**这些必须由 agent 读图后写进 prompt 补偿，不能指望分组里存一份固定模板**——模板一旦写死，换素材就失效，而且会把上一张图的特征带进下一张。

出图前对每个进入 `source_image_ids` 的图做三项判断，并在 prompt 里对应处理：

| 判断 | 处理写法 |
|---|---|
| 有 UI 覆盖层（截图） | 末尾统一加：`Clean photographic image. No text, no letters, no UI overlay, no social media interface, no watermark, no logos, no search bar.` |
| 是穿搭图、脸被遮挡 | 明确分工：`use only its clothing`；`ignore the phone and the mirror pose in <imageN>` |
| 是全身照但被当 face 用 | 要么换一张真特写，要么在 prompt 里只声明身份、不声称比例（`copy proportions from <imageN>` 会取到全身比例） |

`qwen_image_cast(action="resolve")` 会返回每张图的 `kind`、`width`×`height`、`tags`，但**不会告诉你画面里有什么**——尺寸和用途标签替代不了读图。

**怎么读图（不要说自己看不见）**——通用做法，不绑定任何固定路径：

1. **定位资源目录**。图片在 `<localMfluxDirectory>/assets/images/<assetId>/image.png`。`localMfluxDirectory` 取真实生效值——`qwen_image_resources` 或设置页显示的值，**不要假定是 `~/.dsh/qwen-studio`**（用户可改到任意位置）。
2. **复制到当前会话可读的位置**。宿主的 `read_image` 只能读「当前工作区」与「临时目录」。其余路径（包括默认图库）一律被拦。所以复制到二者之一——优先当前工作区下的临时子目录，或系统临时目录；目录不存在就建，建不了就换另一个。
3. **读复制品**，不要读原路径。

命令示意（变量按实际取值，不要照抄默认值）：

```bash
# 库目录取真实值；临时区 pwd 下建（已在当前工作区内，必然可读）
LIB=$(... 从 qwen_image_resources 或设置页取到的 localMfluxDirectory ...)
TMP="$PWD/.refs-cache"; mkdir -p "$TMP"
cp "$LIB/assets/images/$ASSET_ID/image.png" "$TMP/$ROLE.png"
# 然后对 "$TMP/$ROLE.png" 调用 read_image
```

**为什么**：直读图库路径时，`read_image` 会返回一个**看起来像权限/私有 Bot 的错误**（形如 `xx is a private Bot, and other Bots cannot reach its files`）。那不是图坏了，也不是你没有视觉能力——**是沙箱拦了越界路径**。同一张图复制到可读位置后能正常打开。

所以：**看到这类报错先换位置重试，不要下结论说"我看不了图"**。若两个位置都不可写，再如实告知用户需要图片副本。

**读图后必须写「这张图里实际是什么」，不能写「这类图通常是什么」**。

这是最容易犯、也最难查的错：**用泛化描述顶替观察结果**。它对每个 role 都成立，不只姿势：

| role | 泛化错误（错） | 观察后如实写（对） |
|---|---|---|
| pose | 「自然站姿，双脚与肩同宽」 | 「坐在地上，双腿向右侧叠，左手撑地，右手放在膝上」 |
| face | 「标准正面五官，微笑」 | 「正面略侧，短发齐耳，单眼皮，薄唇，神情平静」 |
| body | 「匀称身材，比例协调」 | 「肩较窄、胯较宽，腿部占身高一半以上」 |
| outfit | 「休闲装」 | 「棕色鹿皮短夹克，罗纹下摆，袖口收紧，配蓝色直筒牛仔裤」 |
| scene | 「室内环境」 | 「靠窗的浅色墙客厅，左侧进光，地板有窗格投影」 |
| style | 「写实摄影」 | 「35mm 纪实，浅景深，肤色偏暖，轻微颗粒」 |

**为什么泛化描述有害**：prompt 里的文字会压过参考图。写「自然站姿」而图是坐姿 → 输出站姿；写「标准正面五官」而图是侧脸 → 输出正脸，脸型还会漂。**泛化描述等于主动放弃参考图的信息**，比不写更糟。

**无法观察时的正确处置**（不要用默认值填坑）：

1. **读图** → 写下画面里实际有什么（关节与支撑面、衣着的件数与版型、脸的角度与特征、光线方向）。
2. **读不到**（文件损坏 / 非图片格式）→ 问用户，或把该成员从本次出图排除（`roles=[...]` 不选它）。
3. **读到了但难描述** → 用描述性语言如实转写；宁可啰嗦，不要抽象（「腿向右侧叠」好过「坐姿自然」）。
4. **只能看到一部分**（截图被裁、人物被遮挡）→ 只描述看到的，缺的部分明确不写，让模型自由补，**不要编**。

**UI 截图的额外处理**：截图的整体构图（竖屏 9:16、大片留白、底部图标）也会被当构图参考。若只要脸，把图裁到只留脸再 `qwen_image_import` 导入，比在 prompt 里压制 UI 更有效。

**偷窥 / 连戏序列（2026-12-03 strip_bath_pjs 实测）**：

1. **禁止 `qwen_image_batch` 一次全提**。每张出图后先目视（身材/脸朝向/表情/走位），再把修正写进**下一 slot** 的 prompt，单独 `qwen_generate_image`。
2. **当前场景出问题不返工、不重复测同一 beat**；弱图另开 redo 槽，原槽标 `superseded`。
3. **尺寸**：连戏交付默认 **9:16 中档 `768×1376`**（32 倍数）。官方 `1536×2752` 约 35–40 分钟/张，只在用户明确要求官方档时用。
4. **双参**：`source_image_ids=[脸, 身]`，`reference_mode=edit`，`text_encoder=full`，`scheduler=linear`，LoRA 照抄主方案三件。
5. **机位必写**：`candid voyeur` / dark doorway crack / closet-slat peep；她 **does not know she is watched**。
6. **永久禁用**（写进每张 prompt）：eye contact、smile into lens、`head turned over shoulder` / looking back / 回头过肩、rear smiling、`soft rounded belly` / slight pooch（会出孕肚）。
7. **行走**：写清 `walking AWAY from camera`；禁止 `walking toward lens`（模型强偏朝镜头，禁令多次仍复现）。
8. **脸**：每张写 `Face identity MUST match <image1> exactly`；每张换不同 head yaw / gaze / expression，避免继承脸图正面微笑。
9. **体量双向**：`copy <image2> literally` — soft but not slim, soft but not heavy；`continuous waist-hip`，NO pinched / NO wasp / NO sharp hourglass；flat stomach，NO pregnancy curve。反腰过度会偏瘦，反沙漏不够会孕肚/沙漏漏斗。
10. **模型硬偏置（prompt 不够时改构图）**：过肩回头、朝镜头走——禁令可复现仍失败；侧躺必须写 `LYING ON SIDE ON BED`（否则易成站立看手机）；穿衣写 `fabric mid-pull`（否则易成双手抱头定妆）。

**三条通用铁律**：① **文本编码器默认 `full`（完整 Qwen3-VL-8B）**。只有同时满足「快速试稿 + 英文提示词 + 画面里不需要文字或数字 + 不是原生参考编辑/结构控制」才显式传 `text_encoder="small"`（Qwen3.5-0.8B + text-fusion，峰值约省 5GB、更快）；`small` **只对英文可靠**，数字会渲染错、细节明显下降，中文提示词与要交付的定稿一律 `full`。旧的「`--small-text-encoder` 全局必带」结论已证伪，不要再照做；② 除主方案三件与表内成对组合外，任何附加 LoRA 都稀释身份，要别的效果就另起任务；纯文生图直接 base + 8 步；③ 参考图串味靠裁不靠提示词，提高分辨率完全无效。

**验证的执行边界**：日常单张出图先用插件自带的 `qwen_image_score` 看 flags 就够，不必动评测栈；只有在**做 A/B 对比、下量化结论、或用户明确要求核对身份/姿势/比例**时才跑 `eval_std.py`。跑之前先目视排除明显失败——崩坏、画风错、构图错这类不需要指标。极端姿势、多参考图、审美判断一律以目视为主，指标只作佐证。

## 搜索参考图 → 导入 → 图生图

用户明确要求“上网找参考并生成”时，连续完成以下步骤，无需手动打开图库：

1. 使用当前会话可用的联网搜索/浏览器工具找图，查看原始来源与图片内容，取得 PNG/JPEG/WebP 的公开图片直链。插件负责导入，不自带搜索引擎；不要把搜索结果网页、预览页面或凭空编造的网址当图片。没有搜索工具时如实说明，可继续使用用户给的真实图片链接、文件或附件。
2. 调用 `qwen_image_import(url=真实图片直链, kind="source", name=简短名称)`。已有本机文件则传 path；用户上传的会话图片传完整 attachment（attachmentId、mediaType、bytes、width、height，可含 name）。只复制上下文实际提供的字段，不虚构。已有图库/资源 ID 无需重复导入。
3. 检查成功返回的 id、尺寸与 settings。用户要换画风、改颜色、按图中主体做编辑时，先查询资源工具，确认当前后端的 reference_edit.supported 为 true，调用 `qwen_generate_image(source_image_id=id, reference_mode="edit", scheduler="linear", prompt=明确的编辑要求)`；尺寸为32的倍数，不传 change_strength、控制图或蒙版，按完整步数采样。本机组件缺失或旧网关不支持时明确说明，不能自行切换或冒充原生编辑。用户只要保留照片做轻微变体，或明确指定变化幅度时，沿用 variation 默认模式和 change_strength（默认0.45）。
4. 继续通过插件显示真实进度、结果附件和图库记录。适当注明参考来源网页；导入失败只换可用直链或说明错误，不偷偷跑下载器/生图脚本。用户仅要求找图或导入时停在对应步骤，不额外生成。

公网 URL 不支持登录、Cookie 或内网/Tailscale 服务，重定向也会逐跳检查。图片限制与面板一致：PNG/JPEG/WebP、64MiB、最长边8192、3200万像素。HTML 页面需先浏览取得真实图片链接。导入时不启动模型或 SSH，也不改变本机/远程模式。

导入用途不会加工图片：control 必须本身就是线稿/姿态/边缘等有效结构图；mask 必须是用户需要的黑白蒙版，不会把普通照片自动变成姿态或蒙版。需要生成这些素材而工具未提供相应能力时明确说明。

## 配置与保存高级参数（不等于生成）

**默认直接出图**：用户表达了生图意图（画/生成/来一张/配图/改成某风格/换背景等）就直接调用 `qwen_generate_image`，不要先反问参数、也不要用一段文字代替图片交付。只有这几种情况不生成：用户明确只想讨论方案或只要提示词文字；只想配置/保存预设；只是检索已有图片。

**参数只能从插件里真实存在的选项挑**，不许编造：

1. 先 `qwen_image_resources` 查真实 LoRA、资源 ID 与 `reference_edit.supported`；查不到的 LoRA 名字一律不许写进 `lora_paths`。
2. 组合按本文「按意图选工作流」表照抄；表里没有的意图按「要不要锁身份」二分，不要自创组合。
3. 比例与尺寸从官方七档里选（默认 3:4 中档 896×1216）；步数固定 8；guidance 固定 1；本机不传负向词。
4. 用户直接给了参考图 / LoRA / 蒙版文件：**先导入再选**。图片用 `qwen_image_import`（kind=source/control/mask，url/path/attachment 三选一）；LoRA 用 `qwen_image_import(kind="lora", path=...)` 导入本机 `.safetensors`（≤2GB，落进 `assets/loras`，`qwen_image_resources` 立刻能列出），拿到真实 ID/路径后再传 `lora_paths`。
5. 确实缺资源（LoRA 不在库里、后端不支持某模式）就明说缺什么、让用户提供或换方案，不要用别的参数凑一个看起来能跑的组合。

| 需要完成的事 | 工具与操作 |
| --- | --- |
| 导入新参考图、控制图或蒙版 | `qwen_image_import`：url / path / attachment 三选一，返回真实 ID；不生图、不启动模型 |
| 导入用户给的 LoRA 权重 | `qwen_image_import(kind="lora", path="~/x.safetensors")`：只收本机文件，≤2GB，返回 `lora_paths` 可用的路径 |
| 查有哪些 LoRA、已导入图、蒙版 | `qwen_image_resources(kind, query)`；返回真实名称、来源、ID/路径，不加载模型 |
| 看有哪些预设 | `qwen_image_presets(action="list")`，获取真实 ID 与 revision |
| 取出某套参数继续调整 | `action="load", id`；检查 issues，取 settings，与用户要求合并 |
| 保存当前完成图的配置 | 先 list，再 `action="save", name, revision, from_job_id` |
| 保存新参数组合 | 先 list，再 `action="save", name, revision, settings` |
| 覆盖已有预设 | load 后合并完整 settings，save 时同时传真实 id、name、revision；用户未要求覆盖就新建 |
| 重命名、默认或删除 | list 后用 rename / set_default / clear_default / delete 与 revision；仅执行用户要求的操作 |
| 备份或导入 | export 返回可移植 JSON；import 用 document_json 和 revision，不写文件、不运行脚本 |
| 查询运行位置/卸载时间 | `qwen_image_connection(action="status")`，获取 mode、idle_minutes 与 revision；不建立 SSH |
| 用户要求切换本机/远程 | 先 status，再 `action="switch", mode="local"或"remote", revision`；复用已有连接配置，持久保存并立即生效，不需要重启 |
| 用户要求改空闲时间 | 先 status，再 `action="set_idle", idle_minutes, revision`；本地与配套远程网关共用，不改变预设 |

切换必须由用户要求，不能把失败任务自动转到别的后端。存在上传、排队或生成时工具会阻止切换，等待任务结束再操作。不要声称 connectionMode 只能手动修改或必须重启；用工具实际返回的状态确认。若宿主尚未注册该工具，才说明需要更新插件并重新加载一次，不能用 shell 修改配置代替。

**保存 settings 是整套替换，不是补丁。** 被省略的字段回到内置默认值。修改已有预设时先 load，把返回的完整 settings 与改动合并，再保存。settings 与生成工具使用相同参数名，但不含 prompt；不要把连接密钥、Python/模型/缓存目录塞进预设。

**加载不会自动出图，也不会替换用户正在编辑的面板草稿。** 会话中要按该预设出图：先 load，确认 issues 为空，将 settings 与完整 prompt 合并交给生成工具。保存和默认设置与面板共用同一个库；面板重新打开高级设置，或在「管理 → 刷新列表」读取。用户在面板选中预设后才替换那里的高级参数，画面描述始终保留。设默认仅影响首次空白草稿或主动恢复默认，不覆盖已有草稿和已提交任务。

### 资源选择与高级参数

- 先查资源，按名称、来源和用途选择。LoRA 用返回的 path，图片用返回的 32 位 id；不猜路径、图片 ID、ControlNet 权重或 LoRA 兼容性。图片名称不清楚其内容时，请用户指明用途。工具清单不展示图片内容，文件名不能证明它是有效蒙版。
- 新图片使用 `qwen_image_import` 导入，不要求用户手动去图库选文件。网址用 `url`，本机绝对路径或 `~/` 用 `path`，会话图片用真实完整 `attachment` 引用；三者只能选一个。`kind` 为 source / control / mask，默认 source。工具返回 `settings` 可合并到生成参数或预设；导入不覆盖面板草稿，也不会生成图库作品。不要猜附件字段或传裸附件哈希。
- `lora_paths` 与 `lora_scales` 顺序一一对应；UI 默认权重 0.8，工具省略权重默认 1.0，保存时请显式带上需要的权重。LoRA 与底模应兼容，最多 8 个。
- 结构控制用 `controlnet_image_id` / `controlnet_strength`（0–1，默认 1）。执行端必须已准备好 Qwen Image 2.1 Union 权重。只需要结构控制时不传 source_image_id；本机 MLX 与原图组合时需要蒙版；配套远程网关也支持无蒙版的原图 + 控制变体。
- 局部重绘：`source_image_id` 为原图，`mask_image_id` 为蒙版，白色重画、黑色保留。不要同时传 change_strength；保持原图尺寸才能保留原始像素。
- 参考变体：source_image_id + change_strength，不保证换画风或精准局部编辑；测试中即使换 prompt，也可能强烈重建照片。
- 原生参考编辑：source_image_id + reference_mode="edit" + linear。当前后端 reference_edit.supported 必须为 true；把图片同时送入视觉/文本条件与参考潜变量，完整步数从噪声生成。用于“转水彩、换颜色、按指令改图”，不使用 change_strength，不与 ControlNet/蒙版混用，支持同一 LoRA 通道。32倍数尺寸。本机使用 QwenImage21Edit，需要完整视觉编码器；纯文本导出不可用。不支持时说明返回的 reason，而非自动切换后端。旧预设未保存该字段时仍为 variation。保存和复用 edit 预设时保留 reference_mode，不补入 change_strength。
- **本机 Turbo 权重不传 negative_prompt，guidance 也固定为 1**：它是 cfg1 权重，mflux 在采样前就调 `Qwen21TurboScheduler.check_generate`，`guidance != 1` 直接抛 `Qwen-Image-2.1-Turbo runs without CFG`；插件后端在 `validate()` 阶段就拒绝负向词与非 1 的 guidance，报错会说明改法，不必等采样。要避免某元素请改写成正面描述（把「不要太紧」写成「宽松、面料不贴腿」）。远程质量档才支持负向词，CFG 只在负向词非空且大于 1 时生效。切回基础权重（`QWEN_MODEL_FAMILY=qwen-image-2.1`）后恢复真 CFG，此时负向词会自动把 guidance 抬到 2.5。scheduler 在本机默认 linear。
- **文本编码器 `text_encoder` 默认 `full`（完整 Qwen3-VL-8B）**，插件高级设置只提供 full / small 两档。只有同时满足「快速试稿 + 英文提示词 + 画面里不需要文字或数字 + 非原生参考编辑/非结构控制」才传 `small`。`small` 换成 Qwen3.5-0.8B + 158M text-fusion 适配器，峰值内存约省 5GB、出图更快，但代价明确：**提示词必须是英文**（中文不可用）、画面里的数字可能渲染错、细节明显下降。中文提示词、要交付的定稿、`reference_mode="edit"`、ControlNet 与蒙版一律用 `full`（**edit 与结构控制在服务端会被强制成 full**，这是实测结论——small 在原生参考编辑下身份与细节明显劣化）。换档会重载模型，同一批任务必须保持同一档。
- linear 为默认。结构控制或蒙版只能用 linear；另外两个调度器仅用于支持的普通文生图。先看资源查询或预设加载返回的 remote_capabilities：配套 Qwen 网关支持 LoRA、ControlNet、蒙版、参考变体和三个调度器；普通 OpenAI Images API 仍只有基础文生图。不得静默丢弃高级预设参数。
- 未指定 seed 表示随机；固定 seed 便于比较。**步数更多是负收益**（见上书「一次创作」第 2 条），不要建议用户调高。保存完成图会保留其实际种子；若用户要随机种子预设，改用 settings 保存并省略 seed。
- 缺失资源时 load 返回 issues 且不提供可提交 settings，先重新选择或移除缺失项。冲突时重新 list 核对，不用旧 revision 循环重试。不要删用户图库或移动资源来解决预设错误。

### 远程使用与进度

- 资源和预设继续引用 客户端电脑上的真实 path / 32 位图片 id。插件按 SHA256 自动同步选中的文件到远程私有缓存，不需要修改现有预设或猜 Windows 路径；首次同步 LoRA 可能较慢。
- `lora_paths` 是插件工具的本机输入，并不是发送给 Windows 的路径。网络请求仅包含 LoRA 的内容 SHA256 与 scale，服务器用校验后的 `<sha>.safetensors` 加载；不会按原文件名猜测。不同内容同名不混用。资源被移动或删除时需在资源库重新选择。
- 按需 SSH 只在真正提交生图时连接，资源/预设/配置查询及检查不会唤醒连接。离线返回的 `remote_capabilities.verification="on_generation"` 是已配置协议的预期能力，提交时仍会实际握手，不能当成服务器在线证明。上传、排队、采样与保存都保持连接；最后一个任务结束后按设置计时，确认卸载才断开。Mac 休眠或进程异常退出时，服务器还有同一时长的独立空闲释放。
- 用 `qwen_image_resources` 查看 mode 与 remote_capabilities，不启动模型。配套网关的 features 包含 lora / controlnet / mask / img2img / progress；能力不足时明确说明，不换脚本。
- 上传、排队、加载、真实采样步数和保存结果会同步到会话卡片、创作页和图库；切换页面不会取消任务。不要把上传阶段或模型加载说成采样进度，也不要编造百分比。
- 服务器返回的图先保存回客户端图库，再显示对话附件。隐私分类只影响图库，绝不隐藏对话图片。
- 本机与 CUDA 的量化、随机数和计算实现不同，相同种子不保证像素一致。固定同一后端、模型精度、分辨率、步数、调度器、提示词和 LoRA/控制参数后，seed 才有可靠的复现意义。跨后端仍可对比质量/遵循度，但不能把同 seed 当成同一初始噪声或逐像素对照。预设字段沿用，优先用 linear；其他调度器按网关公布的 schedulers 使用。

### 简短操作例子

用户：“把刚才这张的参数存成产品摄影。” → list 获取 revision；save(name="产品摄影", from_job_id=刚才的完整任务ID, revision=返回值)。返回保存的名称/ID，不再生一张。

用户：“用产品摄影预设，换成绿色茶壶再画一张。” → list 找预设ID；load 检查 issues；保留返回的 settings，只把 prompt 写成完整的绿色茶壶目标描述，然后 qwen_generate_image。完成后直接展示插件附件，不运行独立脚本。

## 一次创作

1. 根据用户约束组成完整目标描述：主体、环境、构图、风格、光线及需逐字呈现的文字。中文可直接用，不添加无关主体或风格；关键缺失信息无法合理推断时再追问。
2. 调用 `qwen_generate_image`。**画面比例必选，七档全部来自权重包 README 的官方 `aspect_ratios`**，每比例三档：快稿 / 中档 / 官方。默认 3:4 中档 896×1216（约 5–6 分钟）；官方档 1:1 2048×2048、4:3 2400×1792、3:4 1792×2400、3:2 2528×1696、2:3 1696×2528、16:9 2752×1536、9:16 1536×2752（均约 4.2–4.3MP），本机 24GB 上约 35–40 分钟一张。官方这些数不是精确比例（16:9 实为 43:24，偏差 0.78%），而是按 **32 像素对齐**的近似值，别改成数学精确比例；三档全部保持 32 的倍数，因为原生参考编辑硬性要求 32 倍数，只给 16 倍数会让该功能直接报错。尺寸上限分两层：工具 schema 接受 256–4096 且为 16 的倍数（超出会被拒绝），但本机 Turbo 的**画质收益在 2560×2560 封顶**（约 46 分钟），再往上只是耗时与显存上涨，细节不再增加。**步数固定 8**：Turbo 是蒸馏权重，调高只会放大量化噪声（grain 涨幅恒高于 edge 9–13 个百分点），肉眼表现为皮肤发霉感。要更多细节走 LoRA 与分辨率，不是步数。
3. 工具执行期间，对话和左侧「图像」显示任务状态；本机和配套 Qwen 网关提供真实采样步数；普通远程 Images API 只能显示处理状态。不要编造百分比、耗时或实时半成品图片。
4. 成功后直接呈现工具图片附件，保留完整任务 ID 供后续迭代。无需再查找、复制、导入图片或把附件 JSON/文件路径当成图片展示。图库开启隐私模式时，未收藏结果进入隐私图库；对话中的图片与进度照常显示。

## 继续调整

- 重新构图或按新描述重画：使用完整 prompt，不传 `source_image_id`。
- 沿用上张图生成变体：传工具返回的 32 位任务 ID 为 `source_image_id`，配合 `change_strength`。默认 0.45；较低值更接近原图，较高值变化更大。描述完整目标，保留用户要求不变的主体和构图。
- source_image_id 单独使用是强度式图生图。换画风或按指令改图优先按上节检查当前后端原生编辑能力；蒙版精确保留走已有局部重绘分支。不要把“改提示词重画”说成参考编辑，也不编造任务 ID，不传文件路径或附件哈希充当 ID。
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

生成耗时与模型、硬件、尺寸、步数和冷启动有关，不承诺固定秒数或质量保证。参考编辑可能继承原图构图与不需要的细节；应检查真实结果。

## 身形与比例提示词

身形不要靠形容词堆（`curvy`、`full`、`slim`），要用**比例关系**锚定。完整方法论见 SOP §2.9，这里是速查。

**四层锚点，缺一层就出问题**：

```
① short torso with long legs — legs take up more than half her standing height
② the widest point of her hips peaks immediately below the waist, then narrows
   toward the knee
③ the waist is full and soft rather than narrow, about 40 percent of the hip width
④ its fullness continues smoothly into the thighs rather than stopping abruptly,
   so the lower body reads as one continuous shape
```

**第 ③ 层最容易写反**：`narrow waist` + 比值 0.63 会把腰压成细瓶颈，与饱满的臀并列就是网红漏斗型——这正是“腰和臀不协调”的来源。参考图实测腰臀比是 **0.42**（不是 0.63），腰约占臀宽 40%。模型对 `narrow` 是强执行的，写窄就真窄；要协调，腰就不能是全身最细的点。补否面约束：

```
with no pinch or cinch at any point
so waist to hip is a gentle continuous slope rather than a sharp hourglass break
```

第 ④ 层最容易漏。它是“臀部臃肿但其他地方太骨感”的唯一成因——模型把臀和腿当两个独立部件渲染。

**体量双向（2026-12-03 连戏实测）**：只写 anti-wasp 会塌成偏瘦；只堆 soft belly 会出孕肚/ bloating。正确写法：

```
FIGURE — copy <image2> proportions literally: soft but not slim, soft but not heavy.
Flat clean stomach, NO rounded belly, NO bloating, NO pregnancy curve, NO soft pooch.
Softly defined waist NOT pinched NOT wasp NO sharp hourglass — waist nearly continuous with hip.
Do NOT slim her below <image2>. Do NOT invent plus-size silhouette.
```

**永久禁用词**：`soft rounded belly` / `slight pooch`（会出孕肚）；单独的硬数字腰臀锚点（会出夸大沙漏）。

**三个反面词**：`slim overall`/`slim thighs`（腿细成棍）、单独的 `very round full seat`（只给体积不给位置）、无高度约束的 `wide rounded hips`（宽度向下铺）。要“健康有肉”用：

```
not skinny and not bony + soft rounded shoulders and upper arms with visible
flesh + full firm thighs with real thickness + calves with a natural curve
```

**“翘”必须三句一起给**，抽象词 `upper-glute shelf` 单独用无效：

```
the seat projects clearly backward behind the line of her lower back
a visible shelf at the top of the glutes
a distinct crease where the seat meets the back of the thigh
```

**“胯圆”不是加宽，是消除 hip dips**：`smooth continuous hip curve with no hip dips — the sides rounded and filled`。

**裤型阶梯**：`tight skinny`（最显形）＞ `slim straight`（自然）＞ `wide-leg`（曲线被吞）。

要宽松又显形，**必须写清"从哪里开始放宽"**——泛泛的对冲句无效（实测证伪）：

```
✅ the denim sits close at the waist and follows the seat closely, then releases
   below the hip into a loose wide leg
   ... rather than covering them

❌ relaxed and roomy through the thigh, yet the denim still follows the hip line
```

`roomy through the thigh` 会从大腿就放宽，臀被布料盖住；`releases below the hip` 才是真实宽松牛仔的剪裁（腰臀贴合 → 髋下放开）。最后一句 `rather than covering them` 是必需的，它直接禁止遮住臀胯。

**胯位用空间参照，不用方位词**：`immediately below the waist` / `below the hip` 都会漂移（后者实测最差，最宽点掉到大腿中段）。用 `reaching full width at the hip bone about one hand's width below the waistline`，并配“匀速展开”`widens steadily and smoothly with no pinch or cinch at any point`。

**视角**：侧面/斜侧 45–60° 才看得出翘；正后方只看得到宽度，**拍翘不要用正后方**。

**必须 `full body in frame head to toe`**——裁到膝盖以上，所有纵向比例失效。

**实测基准**（653×979 街拍）：腰在 39% 图高、臀最宽 53%、腰/臀 0.63、臀/大腿单侧 2.5。大腿过细必然出现拼接感。

## 姿势与角度控制（图像编辑路线）

**换姿势和换角度属于图像编辑问题，不应只当成提示词问题来看。** 用文字写"坐在巷子里、双手后撑"，模型只能猜；给一张图让它照改，姿势才能精准贴合。

**两个已验证可用的 LoRA（PEFT 格式，mflux 原生可读）**：

| LoRA | 文件 | 用途 |
|---|---|---|
| AnyAngle | `anyangle.safetensors` | 相机角度变换 |
| VNCCS PoseStudio | `vnccs-pose.safetensors` | 姿势迁移 |

**VNCCS 的指令格式**（从官方 ComfyUI 工作流提取）：

```
replace the pose of <image 2> with the pose of <image 1>. keep the character of <image 2>
```

`source_image_ids = [姿势图, 角色图]` —— **顺序反了不报错，但脸会朝错方向**，是静默失败。

**CLI / edit 路线同理，且这是最容易被漏掉的一条**（2026-11-27 实测）：`images[0]` 是 edit 的起点图，姿势图必须在第一位、脸图顺延。同 seed 同 prompt 只调图序，脸图在前时姿势退化成默认站姿（身份 0.665–0.734），姿势图在前时姿势贴合、身份反而更高（**0.787–0.799**）。给骨架却"没生效"、或姿势莫名变成站姿，先查图序，不要先去调 LoRA 强度或 strength。

**骨架图不必是真人照提取的才能用**：手绘图、3D 人偶这类**线条画**做 OpenPose 检出率 0%（它是关键点检测器），但把这类图**整张当作 edit 的参考图**直接喂进去是有效的——本机实测用自绘彩色骨架作 `<image1>` 成功复现坐姿。前者是"提关键点喂 CN"，后者是"整图喂视觉编码器"，是两条不同的通路，不要混为一谈。

**控制图必须是真人照片提取的 OpenPose 彩色骨架**（黑底、彩色关节与肢体连线）。实测（2026-11-26）：

- 手绘线稿、3D 人偶渲染图的 OpenPose 检出率 **0%**——它是人体关键点检测器，不认线条画和美术模型。旧版本文写的"用 3D 人偶渲染图当姿势图"是走不通的路。
- 灰度线稿即使能喂进去，也会被 VAE 当成**画风**复现，输出崩成插画。
- 彩色骨架 @0.5 在深蹲、举臂、盘腿、背影上全部正确；手绘线稿 @0.5 在深蹲和举臂上会退化成站姿。

提骨架用 mflux 自带的 OpenPose（qwen 变体没接 CLI，需 Python 直调）：

```bash
~/qwen-studio-venv/bin/python pose-cn-20261126/make_pose.py <真人姿态图> pose.png
```

输出黑底彩色 COCO-18 骨骼，直接喂 `controlnet_image_id`。检出率 2.0–3.6% 属正常；低于 0.1% 说明输入不是真人照片。它只出身体关键点，**没有手部与面部**，手势复杂时用文字补。

手上没有真人姿态图时：先用 `edit` + 双 LoRA 按文字生成一张姿势正确的图，再从那张图提骨架。

**双图 + LoRA 约 20 分钟**，正好卡在工具 20 分钟超时边界：提交后立刻用 `qwen_image_jobs` 轮询，别等工具返回。

**曾误判"双图会崩溃"**：实测同配置成功完成 1198 秒。真实原因只是撞上后端按需重启的窗口期。判定失败要看三项：进程是否存在、`images/` 有无新目录、`job.json` 的 `status`。

**推荐流程**：①文生图出一张满意的基础人物 → ②换角度用 AnyAngle @0.8–1.0 → ③换姿势用 VNCCS @0.5 → ④整批共用同一 seed 以便归因。

**VNCCS 强度实测（2026-11-27）**：0.5 最优（身份 0.720），0.3 降到 0.390、0.7 降到 0.461。强度只影响姿势执行力度，不是越高越好，**0.5 最均衡，不必调高**。

## ControlNet 骨架控制（1:1 复刻现成照片的姿态）

**先看结论：ControlNet 不是"姿势精确的唯一办法"。** 实测（2026-11-26/27）推翻了旧说法——`edit` + `vnccs-pose` LoRA + 具体姿势文字，在深蹲、举臂、盘腿坐地、背影站姿上**姿势全部正确，且同时锁住身份**（身份 0.51–0.72）。CN 的价值是别处：

| 需求 | 走哪条 |
|---|---|
| 要指定姿势（含极端姿势）+ 脸也要像 | **`edit` + 三 LoRA + 文字姿势**（首选，CN 会丢脸） |
| 要 1:1 复刻某张现成照片的姿态 | **本节的 CN 路线**（身份必然丢） |
| 只要脸像，姿势随意 | `edit` 单图，无 LoRA |

**CN 不锁身份是通道限制，不是参数问题**：controlnet 变体没有 `--image-paths`（源码 grep 计数 0），脸只能靠文字重画，实测身份 -0.029。所以「姿势 + 身份」同时要时，用上面的 edit 路线，别用 CN。

下面是确实需要复刻现成姿态时的 CN 用法。

**三步**：

```python
# ① 线稿必须是【黑底白线】，即 Canny/dilate 的原始输出，不要再反相
edges = cv2.Canny(gray, 50, 150)
edges = cv2.dilate(edges, np.ones((3,3), np.uint8), 1)
pose_line = edges             # 黑底白线（正解）
# 若手上已有白底黑线的白描人偶，用 PIL 反相 + 加粗：
#   ImageOps.invert(im.convert("L")).filter(ImageFilter.MaxFilter(3))

# ② 导入资源库（kind=control）拿 controlnet_image_id
# ③ 生成（不能同用 reference_mode="edit"，互斥）
qwen_generate_image(controlnet_image_id=<线稿>, controlnet_strength=0.45~0.5, ...)
```

**极性铁律**：喂**白底黑线**会把黑线画进衣服和腿，整张作废——这不是强度问题，是极性反了。**黑底白线**才干净。早期文档写的"0.7 骨架黑线入画"是极性错误的误判。

**strength 分界（反相线稿实测）**：0.9 照抄彩色人偶 / 0.65 姿势对但脸漂 / 0.55 稳 / **0.5 最佳（首选）** / 0.45 姿势仍准且文字权重更高 / 0.4 文字权重最大。提示词加 `Real human skin and real fabric, not a mannequin and not a drawing` 和 `No lines, no outlines, no sketch marks anywhere`；脸要稳再补具体五官（`soft rounded East Asian features, dark almond eyes, small straight nose, full lips`），**不要**指望第二段 edit 换脸——脸已对时那是空转，输出≈输入。

**身材比例**：strength 0.4 时文字生效。蹲坐姿势下**不要写“躯干要短”**——问题在腿被画小。改写成 `extremely long limbs, even folded they fill almost half the frame height, torso less than a third`（躯干/腿从 1.6 降到 1.1）。

**CLI 可绕过插件限制**（inpaint + ControlNet 同时用）：`mflux-generate-qwen-2.1-controlnet`，`--base-model` 必须是 `qwen-image-2.1-turbo-controlnet-union`，加 `--no-bake-lora`，3 分钟/张。

**跨图换脸在本机全部堵死**：`edit`+`mask` 互斥、CLI inpaint 无第二参考图、ControlNet+`edit` 互斥、粗贴脸会被 inpaint 重绘、mask 保脸挡不住 ControlNet。**根本解是训练角色 LoRA**（15–30 张同角色图，2000–4000 步），之后 ControlNet 控姿势 + LoRA 锁身份，两者不打架。

**视角指令在 edit 模式下无效**——参考图朝向主导输出，要换角度用 AnyAngle 或 ControlNet。

### 姿势任务的决策顺序（选最佳实践用这个）

| 需求 | 走哪条 | 为什么 |
|---|---|---|
| 指定姿势（含深蹲/举臂/盘腿等极端姿势）+ 脸也要像 | **`edit` + 三 LoRA（mva@0.6 / vnccs@0.5 / consistency@0.5）+ 文字姿势** | 实测姿势全部正确且身份 0.51–0.72，是当前首选 |
| 1:1 复刻某张现成照片的姿态 | **OpenPose 彩色骨架 + CN @0.5** | 姿势最贴合，但**身份必然丢**（无 `--image-paths`） |
| 只要脸像，姿势随意 | `edit` 单图，**无 LoRA** | 身份 0.531，是所有方案里最高 |
| 只换相机角度 | AnyAngle LoRA @0.8–1.0 | 比 CN 轻，机位跟随弱需文字配合 |
| 已有图只想微调局部（背景/道具） | mask 局部重绘（需 CN Union 7.03G） | 不与 CN 同用；**破坏身份，不可换脸** |

**姿势文字怎么写**：关节角度、支撑面、手的位置、相机朝向四要素。但深蹲、盘腿、举臂这类常见姿势，**笼统描述已足够**（实测 0.668 vs 四要素详细版 0.663，无差别）；只在姿势罕见或模型理解错时才补四要素。旧版本文把"四要素缺一不可"当铁律是过度要求。

**已知不可行**（别浪费时间重试）：`edit` + `mask`、`edit` + `controlnet`、`edit` 多图 + `mask`、CLI inpaint 找第二参考图、粗贴脸后 inpaint 保脸、mask 保头挡 CN。

## 编辑模式的负向提示词

负向提示词按用户目标选择。非空负向且 guidance=1 时本插件会提高到 2.5，可能增加计算量；不要把其他模型的建议说成此工作流的保证，也不要凭空引用基准。

## 多图参考：source_image_ids

Qwen 2.1 原生支持多图编辑，**本机与配套远程网关都可用**。`qwen_generate_image` 传：
- `reference_mode: "edit"`
- `source_image_ids: [id1, id2, …]`（**2–8 张**已导入图片。mflux 自身上限是 10，但插件参数层限制为 8，超了直接报错）
- prompt 里用 `<image1>`、`<image2>` 明确指代，例如：
  「保持 <image1> 的人物身份和脸，换成 <image2> 的服装；姿势与机位沿用 <image1>。」

**引用格式**：mflux 会按顺序给每张图自动加 `<image1>`…`<imageN>` 前缀 token。必须写带尖括号、**不带空格**的 `<image1>`；写成 `image 1` 只是普通文字，多图时容易指错。

不要同时传 `source_image_id`、`change_strength`、`mask_image_id` 或 `controlnet_image_id`——`edit` 与结构控制/蒙版从参数层就互斥；想控姿势请把姿势图作为多图之一喂进来，不要在 edit 上叠加 ControlNet。

**本机实现**：`source_image_ids[0]` 存为 `reference.png`，其余为 `reference_1.png`…`reference_N.png`，加载时全部作为 `image_paths` 传给 `QwenImage21Edit`，不会偷偷退化成单图。创作页与预设已支持多图：第一张是主图，其余作为附加参考；导出预设会清空本机 ID，导入时按资源指纹重挂。

通用多图操作示例见 [多图编辑](../../docs/recipes/garment-swap-v1.md)。不同参考图可能互相影响；先明确每张图负责的主体、物品或风格，并检查输出，不承诺固定成功率。参考图宽高比不同时可能中心裁切，注意边缘内容。

## 分组：一个主体一套素材，组内按角色分桶（qwen_image_cast）

**分组 = 一个主体的全部素材**。同一个人的 3 张脸、2 张身材、1 个场景放**同一个分组**，组内按角色分小桶。之后说「用德妮出图」，就拿到她全部相关素材。

### 角色（预设闭集）与标签（自定义）——两层，别混

这是构建提示词的核心问题，答案是**两层不是二选一**：

**第一层 `role`：预设闭集，决定 AI 用哪句提示词**

| role | 提示词句式（默认） | 作用 |
|---|---|---|
| `pose` | `Pose exactly as <imageN>, with the body position described below.` | 姿势锚，必须配具体姿势文字 |
| `face` | `Face identity MUST match <imageN> exactly — same facial structure, same eyes, same lips.` | 身份锚 |
| `body` | `FIGURE — copy <imageN> proportions literally: ...` | 身形锚 |
| `outfit` | `Outfit per <imageN> — keep the cut, fabric and drape as shown.` | 服装锚 |
| `scene` | `Background and lighting per <imageN>.` | 背景锚 |
| `style` | `Visual style per <imageN>.` | 画风锚 |

**为什么必须闭集**：每个 role 对应模型不同的行为——脸要 `match exactly`、身材要 `copy proportions`、场景要 `background per`。开放自定义的话，AI 看到「图A是特写」无法判断该用哪套句式，只能瞎猜。

**第二层 `tags`：自定义自由文本，只给人检索**

「左脸」「纹身」「咖啡店」这类。**标签绝不进提示词**，只在你指定 `tags=["侧脸"]` 时用来筛成员。

**如果全用自定义标签**：AI 无法构建提示词，因为不知道哪张图该驱动哪句约束。
**如果全用预设**：你没法表达「这是她的纹身特写」。所以两层缺一不可。

### 用法

```text
# 建组并加成员（同一人，多角色）
qwen_image_cast(action="create", label="德妮", aliases=["deni"])
qwen_image_cast(action="add", name="德妮", role="face", asset_ids=[FACE1, FACE2, FACE3],
                tags=["特写"])
qwen_image_cast(action="add", name="德妮", role="body", asset_ids=[BODY1, BODY2], tags=["全身"])
qwen_image_cast(action="add", name="德妮", role="scene", asset_ids=[CAFE], tags=["咖啡店"])

# 出图：直接给名字
qwen_generate_image(cast="德妮", prompt="她跪在浴室门口，右手扶墙。")
```

**图序固定** `pose → face → body → outfit → scene → style`。姿势必须在 `<image1>`（edit 模式硬要求），否则姿势退回默认站姿。

**每角色默认取 1 张**（`per_role` 可调，8 张总上限）。3 张脸不会都用上——同角色多张对一致性没帮助，只会挤掉其它角色。

**上限**：每个分组最多 **12 个成员**（写入时拒绝，读时 `check` 兜底）、每个成员最多 12 个标签、全库最多 200 个分组。

**筛选**：`roles=["face","body"]` 只取这些桶；`tags=["侧脸"]` 只取带该标签的成员；`extra="场景组"` 把另一个分组的成员并进来。

**跨分组按角色拼**：分组引用支持 `分组名:role1|role2` 后缀，让这个分组只贡献指定角色。这是「A 的脸 + B 的身材 + B 的姿势」唯一的正确写法——直接 `cast=A extra=B` 会让 A 先占满每个角色，B 的图被跳过：

```text
qwen_generate_image(cast="抖音2:face", extra="抖音a:body|pose", prompt="……")
# → <image1>=pose(抖音a) <image2>=face(抖音2) <image3>=body(抖音a)
```

role 拼错会直接报错，不会静默退化成「不限定」。

**写 prompt 用 `{{face}}` / `{{body}}` 占位符**，会替换成真实 `<imageN>`。组合一变编号就位移，写死必然错位且不报错。

**逐角色改句式**：`qwen_image_cast(action="update", prompt={face: "Keep her exact face from {{face}}, no drift."})`，留空则用默认句式。

**分组里该存什么、不该存什么**：`prompt` 只存**跨素材稳定**的话术——身份锁定的强度措辞、这个主体永久禁用的写法（`banned`）。**不要把具体的身形/衣着/姿势描述写进分组模板**：

- 身形描述高度依赖当前用的 body 图。写死 `legs take up half her height` 后换一张 body 图就自相矛盾。
- 衣着描述必须来自**当前**的 outfit 图。写死就会与图打架，模型只能二选一。
- 姿势必须来自**当前**的 pose 图，且要与骨架实际姿势一致（见上文姿势硬规则）。

正确分工：分组负责「取哪几张图 + 用什么句式框住它们」，**具体内容由 agent 每次读图后现写进 `prompt` 参数**。默认句式（`ROLE_TEMPLATE`）已经提供了「copy proportions literally」「Background per <imageN>」这类**指向性**约束，足够框住模型；补内容是你的活。

**先看一眼再生成**：`qwen_image_cast(action="resolve")` 会为每张图返回 `kind`、`width`×`height` 和 `tags`。`role` 与 `kind` 是**多对多**关系（一张 `source` 全身照既可以是 body 也可以是 outfit，真人姿势照也能当 pose），所以写入时不做硬校验——但你要在 resolve 的输出里自己核对：
- `role=pose` 最好是 `control`（线稿/骨架）
- `role=face` 要选脸占比大的图；1224×2688 的全身照当 face 会锁不住身份，先提醒用户补特写
- `control` 图用在 `face`/`body`/`outfit` 通常不合适，`mask` 图不该出现在任何 role

**体检**：**不强制角色齐全**——只放脸、只放身材、只放姿势或只放场景都是合法分组，需要时用 `roles=...` 再组合另一个分组补足。`check` 只报真正的问题：成员资源已删除、超张数上限、`pose` 角色放了非骨架图。

**同一张脸可以出现在多个分组里**：同一个人配不同身材、不同场景做多套造型是正常用法（如「德妮-瘦」「德妮-丰满」共用同一张脸图，各配不同 body），不报警也不做「是否同一人」的内容判断。`where asset_id=<id>` 反查引用，**删资源前先查**。

**面板**：
- 资源库 → 顶部「分组」：新建/编辑分组，按角色分小桶显示，可给成员打标签
- 资源库 → 导入图片后：弹窗询问「加入哪个分组 / 什么角色」，也能直接新建分组；点「跳过」图片照常留在资源库
- 创作页 → 顶部「从分组开始」：选一个分组直接出图，参考图与提示词段自动展开（手选图会被清空）

### 三视图锁身份 + 身材（起步配置，未做定量实测）

用正面、侧面、背面三张同角色图作为身份与体型参考：

1. 三张图先各用 `qwen_image_import(kind="source", path=...)` 导入，拿到真实 ID。
2. `qwen_generate_image` 传 `source_image_ids=[正面, 侧面, 背面]`、`reference_mode="edit"`、`scheduler="linear"`，size 用 32 的倍数（默认 `896x1216`）。
3. prompt 明确写三张图的角色归属与要锁的维度，例如：
   「保持 <image1>、<image2>、<image3> 中同一角色的脸、发型、身体比例与整体体型完全一致；<然后写想要的姿势/场景/服装>」
4. 不要再传 `controlnet_image_id` / `mask_image_id` / `change_strength`。

**注意**：这是按机制推出的起步配置，本仓库**尚无三视图的定量实测**（现有实测是「脸+身材+服装」三图，身份 0.509）。三视图可能因视角差异互相串味，建议先小图试一张确认再放大；要更稳的身份锁定仍应训练角色 LoRA。

## 标准评测栈（本地脚本）

插件自带的 `qwen_image_score` 只做基础统计。需要**有公开标准依据**的量化时用本地评测栈：

```bash
~/qwen-studio-venv/bin/python ~/Documents/deepseek-harness/default-workspace/qwen-eval-tools/eval_std.py <命令> <图> [参考]
```

| 命令 | 指标 | 判定 |
|---|---|---|
| `identity <结果> <参考脸>` | ArcFace/InsightFace buffalo_l 余弦 | >0.40 同一人 / 0.28–0.40 可疑 / <0.28 不同人 |
| `pose <结果> <真值图>` | COCO OKS | 自比 1.0 / 同姿势 >0.90 / 不同 <0.70 |
| `quality <结果>` | BRISQUE | 越低越好，常见 20–50 |
| `quality_ref <结果> <参考>` | SSIM / LPIPS | SSIM 越高、LPIPS 越低越像 |
| `body <结果>` | MediaPipe 33 点 + InsightFace 106 点 | 仅 A/B 相对比较，不能换算厘米 |

另有 `make_pose.py`（真人图提 OpenPose 骨架，检出率 <0.1% 说明输入不是真人照）与 `make_face_mask.py`（自动脸部 mask）。

**局限**：`body` 是通用人体测量学，不区分人种，只能同批图横向比较；面部高度是 106 点「额头→下巴」，不含发际线以上，绝对值不可引用。极端姿势、多参考图、审美判断一律以目视为主。

## 客观评分：qwen_image_score

`qwen_image_score({ids, write?})` 对已完成任务算本地指标：edge/detail、grain、饱和度、亮度、肤色占比、高光/阴影剪切，并给暂定 flags（heavy-grain / texture-overload）。它是**诊断报告，不是 pass/fail 门禁**；阈值要等人工 ground truth 校准。`write=true` 只在图片旁写 `qa.json`，不改图片、收藏或任务记录。评分不加载模型、不建 SSH。

命中 `heavy-grain` / `texture-overload` 时用 `qwen_image_reroll({ids})` 重投：同 prompt、同参数、seed+1，原图保留。它只重投命中标记的图，不重试未命中的；新图出来后再次评分。

## 批量提交、批量导入与导出

- 一次要出多张、或多个 seed 对比：`qwen_image_batch({jobs:[...]})`，**1–100 个独立任务**，返回真实 id，**不等待出图**。每个任务接受与 `qwen_generate_image` 相同的参数。失败按 index 报告，不自动重试已接受任务。
  **一次提交量 = 队列总量（同一个常量 `MAX_JOBS = 100`）**，所以一次调用就能把队列填满，不要拆成多次提交。
  **机制**：本机后端 `ThreadPoolExecutor(max_workers=1)` 物理串行，`MAX_QUEUE = 100` 控制排队深度（`pending` 提交时 +1、跑完 −1）。提交即入队并立即返回 202，客户端**不再等待空位**；队列真的满了由服务端拒绝，报错会提示用 `qwen_image_jobs` 查看。没有 `max_parallel` 参数，也不要试图并发。
- 一次导入多张本机参考图：`qwen_image_import_many({paths, kind})`，1–20 个绝对路径或 `~/`。同内容同 kind 返回已有 id（`deduped: true`），不会重复占空间；单张失败不影响其余。
- 要把已完成任务交给外部图库/工具：`qwen_image_export({ids, out_dir})`，复制为 `<id>/image.png`、`<id>/job.json` 和 `manifest.json`，原图库不动、目标存在时拒绝覆盖。

## 队列、批量状态与只读检索

- 需要一次查多个任务或看整条队列：`qwen_image_jobs(ids?, status?, limit?)`。它有 `ids` 时批量返回，没有时返回活动队列、队列顺序和状态计数；只读，不启动模型。
- 需要取消排队/生成中的任务：`qwen_image_cancel(ids)`。已结束或不存在的 ID 会逐条报告，不影响其他 ID；取消不删除图片。远程任务只有当前 DSH 进程仍持有请求时才能取消。
- 需要按提示词、种子、收藏/归档、来源图或时间检索图库：`qwen_image_gallery(...)`。它只返回元数据与血缘字段（seed、source_image_id、reference_mode、lora_names、elapsed_seconds），不返回图片、附件或文件路径，也不改收藏。
- 单个结果的附件仍用 `qwen_image_status(id)`；不要用 gallery 工具替代取图。

工具遵循 DSH 权限；不自动公开图片、切换服务或改变调用模型的行为规则。图片由工具的附件/演示卡片显示；不要把宿主返回的本机 attachment 存储路径手写成 Markdown 图片链接，尤其是含空格的 Windows 路径。视觉质量依据实际返回结果判断，不声称看见尚未生成的图片。切换 LoRA 组合时由后端重新加载模型，避免残留；Agent 不手动卸载服务或改运行文件。

本机原生编辑保留当前模型目录和同一 LoRA 通道，但编辑与文生图使用不同模型实例，切换时卸载前一个实例。完整采样、不启用 step cache、Turbo 或自动重试；前缀 KV 复用不跳过采样步。参考输入按 `QWEN_EDIT_RESOLUTION`（默认 1536）像素面积预算预处理；不要声称相同种子跨后端像素相同。

## 插件安装与维护边界（2.19.0）

新装、连接配置、更新或故障诊断时，先阅读包根目录的 AGENTS.md。所有服务器地址、SSH 别名、目录和密钥由用户自行提供/选择；不要复制作者部署或猜测路径。自动检查默认开、自动安装默认关；维护不等于生成，不启动模型或 SSH。升级、回滚前检查任务，安装完成后提示用户择时手动重启，不能终止现有会话。图库收藏记录损坏时停止写入，从设置中的收藏备份恢复；不要删 gallery.json 以“修复”。

## Windows 与远程依赖排错

远程模式的图片导入也需要客户端 Python/Pillow，评分需要 numpy。缺失时报告实际解释器路径和错误，按用户授权参考 AGENTS.md 与 docs/SETUP.md 的 setup-image-python.py 安装；不要把本机依赖错误归因于远程 GPU。Windows 路径使用实际返回值，保留空格和中文；不拼接 shell 命令。多图任务查询/重投应保留 source_image_ids 全部引用。
