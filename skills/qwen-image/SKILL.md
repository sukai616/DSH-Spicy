---
name: qwen-image
description: DSH 图像工作区：远程 Turbo 快速文生图用 image_mode=turbo，生图优先 qwen_generate_image，同步对话进度与图库；原生参考编辑用 reference_mode=edit；qwen_image_import 导入网址/本机文件/对话参考图，qwen_image_resources 查资源，qwen_image_presets 配置和保存整套预设，qwen_image_connection 实时切换本机/远程并设置空闲卸载；qwen_image_jobs 批量查队列、qwen_image_cancel 取消任务、qwen_image_gallery 只读检索图库、qwen_image_batch 批量提交、qwen_image_import_many 批量导入、qwen_image_export 复制导出、qwen_image_score 本地客观评分、qwen_image_reroll 按标记重投、`source_image_ids` 多图编辑。不改跑独立脚本。
whenToUse: 实际生图、搜索参考图后图生图、按指令改图或换画风、导入图片、参考变体、局部重绘、配置 LoRA/控制图/蒙版/采样、保存或加载图像预设、切换本机或远程生图、调整空闲卸载时间、批量提交或导入、批量查任务/取消任务、按提示词或种子检索图库、导出任务文件、查询资源或已有结果时加载。仅写提示词、讨论方案、搜索已有图片时不自动生成。
---

# 图像：生成与任务恢复

## 执行路由

用户要出图时，使用已注册的 `qwen_generate_image`。它统一管理任务、按需启动、会话进度、图片附件与图库；提示词类技能负责画面描述，执行仍走此工具。若本技能正文已经完整注入，不重复加载。

- 用户说“用 Turbo 快速打样”时，调用 `qwen_generate_image(prompt=完整画面描述, image_mode="turbo")`。该档加载 Qwen 2.1 Turbo 权重，固定 8 步，适用远程纯文生图。用户要求质量档时传 `image_mode="quality"`。省略档位沿用插件设置；单独改步数不会切换模型。
- 常规生图、参考变体、负向提示词、CFG 与支持的调度器，优先用工具当前公布的参数。
- 不用终端、Python/MFLUX CLI、旧生图工具、直接 HTTP 请求或手写图库文件代替插件；不用安装软件、修改插件、运行补丁或手动启动服务。
- 工具缺失、参数未支持或失败时，如实说明具体情况，保留任务 ID。不要静默改跑脚本或切到其他服务。只有用户明确要求使用独立 CLI/其他产品时才采用其指定路线，并说明它不具备本插件完整的会话进度同步。
- 以当前工具 schema 为准。MFLUX 库、独立脚本或其他技能里写过的能力，不代表当前插件已接入。网址、本机文件和会话图片附件先用 qwen_image_import 导入。参考变体与原生参考编辑是两种模式，不把强度式图生图承诺为指令编辑。原生编辑支持兼容 MFLUX 的完整视觉模型和更新后的远程 Qwen 网关，不能承诺任意局部像素精确保留。LoRA、图库控制图与蒙版按下节的限制使用。
- 仅要求提示词、解释原理、讨论画面或找已有图片时，不提交生图任务。

### 速度与质量档位（本机底模 = Qwen-Image-2.1 基础权重）

底模已从 Turbo 蒸馏 checkpoint 换成**基础权重**。基础模型原生 40 步 + CFG，画质上限比旧 checkpoint 高，但慢约 5 倍；快档靠挂 `turbo8` 蒸馏 LoRA 拿回来——它在 8 步 / cfg 1 下与 40 步教师等效（DINOv2 编辑相似度 0.967，CLIPScore 完全持平）。

| 档 | LoRA（照抄） | steps | guidance | negative | 用途 |
|---|---|---|---|---|---|
| **快档** | `turbo8@1.0` | **8** | **1** | **不传** | 构图试错、批量、日常出图 |
| 快档 + 皮肤质感 | `turbo8@0.5` + `anything2real@0.3` | 8 | 1 | 不传 | 雀斑毛孔、纪实真实 |
| 快档 + 商业锐利 | `turbo8@0.3` + `photo-aesthetics@0.5` | 8 | 1 | 不传 | 产品/建筑/杂志硬照 |
| 快档 + 干净美颜 | `turbo8@0.5` + `casual-phone@0.5` | 8 | 1 | 不传 | **必须补触发词 `lbxstyle`** |
| **精修档** | 无 LoRA | **32–40** | **3.5–4.0** | 短质量词 | 定稿、皮肤细节、文字渲染 |
| **编辑档** | **无 LoRA** | **24–32** | **1** | 空或极短 | 参考图改场景/换装/换角度；身份靠参考图条件，**不要挂 turbo8** |

**四条档位铁律**：
1. **挂 `turbo8` 就是 8 步 + `guidance=1` + 不传负向词**。它是 cfg1 蒸馏 LoRA，官方明确 "tuned for 8 steps and cfg 1"，加步数或开 CFG 都不会更好。
2. **不挂 `turbo8` 才能走 32–40 步 + CFG 3.5–4.0**。这是唯一能拿到基础模型原生画质的档；负向词此时才生效。
3. **两档不可混合**。想要"慢但最好"就摘掉 turbo8；想要"快且接近最好"就 8 步 + cfg1，别折中。
4. **edit 一律不挂 turbo8**。参考编辑的身份来自参考图条件，而 turbo8 是把整个 transformer 往 8 步蒸馏方向推，两者抢同一条通路：实测无 LoRA 的身份分是所有方案里最高的（0.531），叠加蒸馏 LoRA 只会让它下掉。edit 走 24–32 步、`guidance=1`，靠图序和裁脸控制身份（见意图表）。

**实测耗时**（本机 M3 / 24 GB，串行）：8 步 256×256 用完整编码器 **48 秒**、用 0.8B 快档 **18 秒**。256 级小图的耗时被首次 Metal 编译主导（首步约 33 秒、之后每步 1.7–2 秒），降步数在小图上收益有限，真正在大分辨率才拉开。768×1024 的旧口径约 10.5 分钟是关闭 LoRA 合并（bake）之前测的，待重测。精修档按前向次数约为快档的 4–5 倍，定稿前建议先用快档锁定构图。

**文本编码器：按意图传 `text_encoder`，不要让人去改环境变量**

编码器决定的是**画面质量**，不只是速度。默认 `full`：

| 值 | 编码器 | 8 步 256² | 什么时候传 |
|---|---|---|---|
| `full`（默认） | Qwen3-VL-8B，16 GB | 48 s | 中文 prompt、画面要出文字/数字、定稿；edit 强制 full |
| `small` | Qwen3.5-0.8B + text-fusion 适配器 | 18 s | 英文 prompt 的构图试错、批量草图 |
| `auto` | 跟随进程环境变量 | — | 用户明确要求「跟随设置」时才用 |

**判据只有一条：这批图的结论会不会被用户拿去用。**（不是看数量）

- **会被用**（挑选、对比方案、交付、发布、给客户看）→ `full`
- **不会被用**（只为确认方向对不对、验证 prompt 有没有被理解）→ `small`

按这个判据落到具体说法：

| 用户说 | 档位 | 为什么 |
|---|---|---|
| 「先看看构图对不对」「试一下这个 prompt 行不行」「大概什么效果」 | `small` | 结论不落地，只用来判断方向 |
| 「出几张我挑挑」「多来几张」「换个风格再来一套」 | **`full`** | 挑选要在同质量下比，低档会让对比失真 |
| 「批量跑 20 张」「这组都要」 | **`full`** | 批量往往是交付，不是草稿 |
| 「定稿」「出正式图」「中文场景」「画面里要有字」 | `full` | 细节与中文语义都要完整编码器 |
| 拿不准 | `full` | 质量优先 |

**数量与被选档位无关。** 要几张都不改变判据——只有「这批图不会被用」才降档。

**同一批任务必须用同一档**：换档会卸载并重载模型（8B 约 30 秒），逐张混用只会更慢。所以先按批次定档，整批提交。

对照（同 prompt、同 seed 42、同 8 步 256×256）：`full` 画出窗格、门洞、枯树枝、人群扬尘；`small` 只剩墙体轮廓和一团人。mflux 对该替代编码器的原始标注是 `[EXPERIMENTAL]`、**English prompts only**、渲染文字里的数字可能出错。

内存：24 GB 机器用 `full` 时系统 swap 会接近打满（实测 28.9 / 29.7 GB），跑图时不要同时开大程序。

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
| 要验证生成结果 | — | — | 先目视排除明显失败，再跑 `eval_std.py` |

**选择规则**：表里没有的意图，按「要不要锁身份」二分——要锁身份就必须走 `edit` 且不加风格 LoRA；不锁身份才用风格类。**不要自创组合**。

**强度标定提醒**：表里 turbo8 的 0.3–0.5 沿自旧蒸馏底模时代，未在基础权重上重测。基础权重是它的设计底模，单独用直接上 1.0；与其他 LoRA 叠加时先按原值起，明显过锐或发霉再往下压，实测后回填本表。

**三条通用铁律**：① `--small-text-encoder` 全局必带（身份 +0.037、显存 −5GB）；② 除主方案三件与表内成对组合外，任何附加 LoRA 都稀释身份，要别的效果就另起任务；纯文生图直接 base + 8 步；③ 参考图串味靠裁不靠提示词，提高分辨率完全无效。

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

先区分用户意图：只问说明就解释；只想配置或保存就用资源/预设工具，不调用生成。只有明确要求出图才调用 `qwen_generate_image`。

| 需要完成的事 | 工具与操作 |
| --- | --- |
| 导入新参考图、控制图或蒙版 | `qwen_image_import`：url / path / attachment 三选一，返回真实 ID；不生图、不启动模型 |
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
- **负向词与 CFG 取决于底模与 LoRA 组合**：默认底模是基础权重 Qwen-Image-2.1，**支持 negative_prompt 与真实 CFG**（文生图默认 guidance 3.5）。但一旦挂 `turbo8` 走 8 步快档，必须 `guidance=1` 且不传负向词——它是 cfg1 蒸馏 LoRA，负向词会让任务直接失败（`runs without CFG`）。scheduler 在本机默认 linear。
- linear 为默认。结构控制或蒙版只能用 linear；另外两个调度器仅用于支持的普通文生图。先看资源查询或预设加载返回的 remote_capabilities：配套 Qwen 网关支持 LoRA、ControlNet、蒙版、参考变体和三个调度器；普通 OpenAI Images API 仍只有基础文生图。不得静默丢弃高级预设参数。
- 未指定 seed 表示随机；固定 seed 便于比较。**步数只在对应档位内有效**：挂 `turbo8` 就固定 8 步、`guidance=1`；不挂才走 32–40 步 + CFG 3.5–4.0。拿着快档的 LoRA 调高步数、或不摘 LoRA 硬开 CFG，两者都只会放大量化噪声做负收益（见「速度与质量档位」）。保存完成图会保留其实际种子；若用户要随机种子预设，改用 settings 保存并省略 seed。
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
2. 调用 `qwen_generate_image`。本机默认走**基础权重、32 步、guidance 3.5**；要快要先挂 `turbo8@1.0` 并显式传 `steps=8, guidance=1`（768×1024 实测约 10.5 分钟）。快速试稿用 1024×1280 或 1024×1792。尺寸上限分两层：工具 schema 接受 256–4096 且为 16 的倍数（超出会被拒绝），但**画质收益在 2560×2560 封顶**，再往上只是耗时与显存上涨，细节不再增加。**步数必须跟档位匹配**：挂 turbo8 就只有 8 步有效，不挂才用 32–40 步；快档上调高步数只会放大量化噪声（皮肤发霉感），精修档压到 8 步会直接欠采样。详见「速度与质量档位」。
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

Qwen 2.1 原生支持多图编辑（远程网关 2.17+）。`qwen_generate_image` 传：
- `reference_mode: "edit"`
- `source_image_ids: [id1, id2, …]`（2–8 张已导入图片）
- prompt 里用 `<image1>`、`<image2>` 明确指代，例如：
  「保持 <image1> 的人物身份和脸，换成 <image2> 的服装；姿势与机位沿用 <image1>。」

不要同时传 `source_image_id`、`change_strength`、`mask_image_id` 或 `controlnet_image_id`。
本机 MFLUX 不支持多图，会直接报错，不会偷偷退化成单图。创作页与预设已支持多图：第一张是主图，其余作为附加参考；导出预设会清空本机 ID，导入时按资源指纹重挂。

通用多图操作示例见 [多图编辑](../../docs/recipes/garment-swap-v1.md)。不同参考图可能互相影响；先明确每张图负责的主体、物品或风格，并检查输出，不承诺固定成功率。参考图宽高比不同时可能中心裁切，注意边缘内容。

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

- 一次要出多张、或多个 seed 对比：`qwen_image_batch({jobs:[...], max_parallel?})`，1–10 个独立任务，返回真实 id，**不等待出图**。每个任务接受与 `qwen_generate_image` 相同的参数。失败按 index 报告，不自动重试已接受任务。
  **串行排队跑很多条**：传 `max_parallel: 1`。`slot()` 等的是「队列里未跑完的任务数 < maxParallel」，**单个任务跑多久与它无关**——一小时的长任务只要进了队列就不受约束。一次提交 10 条也能全部排完，不需要分次调用。
  **机制**：本机后端 `ThreadPoolExecutor(max_workers=1)` 本身串行，队列深度 4（`pending` 在提交时 +1、跑完时 −1）。`max_parallel` 控制**同时占多少队列位**：1=逐条等完再交，4=一次塞满队列。超过后端深度 4 时，`slot()` 会阻塞等空位，这是唯一会「等很久」的情形。
- 一次导入多张本机参考图：`qwen_image_import_many({paths, kind})`，1–20 个绝对路径或 `~/`。同内容同 kind 返回已有 id（`deduped: true`），不会重复占空间；单张失败不影响其余。
- 要把已完成任务交给外部图库/工具：`qwen_image_export({ids, out_dir})`，复制为 `<id>/image.png`、`<id>/job.json` 和 `manifest.json`，原图库不动、目标存在时拒绝覆盖。

## 队列、批量状态与只读检索

- 需要一次查多个任务或看整条队列：`qwen_image_jobs(ids?, status?, limit?)`。它有 `ids` 时批量返回，没有时返回活动队列、队列顺序和状态计数；只读，不启动模型。
- 需要取消排队/生成中的任务：`qwen_image_cancel(ids)`。已结束或不存在的 ID 会逐条报告，不影响其他 ID；取消不删除图片。远程任务只有当前 DSH 进程仍持有请求时才能取消。
- 需要按提示词、种子、收藏/归档、来源图或时间检索图库：`qwen_image_gallery(...)`。它只返回元数据与血缘字段（seed、source_image_id、reference_mode、lora_names、elapsed_seconds），不返回图片、附件或文件路径，也不改收藏。
- 单个结果的附件仍用 `qwen_image_status(id)`；不要用 gallery 工具替代取图。

工具遵循 DSH 权限；不自动公开图片、切换服务或改变调用模型的行为规则。图片由工具的附件/演示卡片显示；不要把宿主返回的本机 attachment 存储路径手写成 Markdown 图片链接，尤其是含空格的 Windows 路径。视觉质量依据实际返回结果判断，不声称看见尚未生成的图片。切换 LoRA 组合时由后端重新加载模型，避免残留；Agent 不手动卸载服务或改运行文件。

本机原生编辑保留当前模型目录和同一 LoRA 通道，但编辑与文生图使用不同模型实例，切换时卸载前一个实例。完整采样、不启用 step cache、Turbo 或自动重试；前缀 KV 复用不跳过采样步。参考输入按 1024 像素面积预算预处理；不要声称相同种子跨后端像素相同。

## 插件安装与维护边界（2.19.0）

新装、连接配置、更新或故障诊断时，先阅读包根目录的 AGENTS.md。所有服务器地址、SSH 别名、目录和密钥由用户自行提供/选择；不要复制作者部署或猜测路径。自动检查默认开、自动安装默认关；维护不等于生成，不启动模型或 SSH。升级、回滚前检查任务，安装完成后提示用户择时手动重启，不能终止现有会话。图库收藏记录损坏时停止写入，从设置中的收藏备份恢复；不要删 gallery.json 以“修复”。

## Windows 与远程依赖排错

远程模式的图片导入也需要客户端 Python/Pillow，评分需要 numpy。缺失时报告实际解释器路径和错误，按用户授权参考 AGENTS.md 与 docs/SETUP.md 的 setup-image-python.py 安装；不要把本机依赖错误归因于远程 GPU。Windows 路径使用实际返回值，保留空格和中文；不拼接 shell 命令。多图任务查询/重投应保留 source_image_ids 全部引用。
