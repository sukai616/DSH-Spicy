# 生图工作流路由（按意图匹配）

> **两份文档的职责边界**（改之前先看这里，避免又漂移）
>
> | 内容 | 唯一真相源 | 本文的角色 |
> |---|---|---|
> | 意图分流、LoRA 组合、模型参数真值（步数/guidance/text_encoder/尺寸规则） | `skills/qwen-image/SKILL.md` | 不重复，只在路线里引用 |
> | 命令骨架、参数起点、实测数据、失败模式、验收步骤 | **本文** | 操作正本 |
>
> 本文曾与 SKILL 各维护一份意图表，已经漂移过两次（1024 vs 1536、edit 是否强制 full）。
> **不要再往本文加意图表**——要改组合先改 SKILL，这里只写「按 SKILL 的 X 行执行」。

**第 0.5 步：读图。** 出图前对所有进 `source_image_ids` 的图**先调 `qwen_image_inspect` 拿可读副本，再调 `read_image`**（不要自己拼 `cp`）；直读图库原路径会被工作区沙箱拦下，报错长得像「权限/私有 Bot」而不是路径问题。**写下这张图里实际是什么，而不是这类图通常是什么**——泛化描述（「自然站姿」「标准五官」「休闲装」）会压过参考图，比不写更糟；读不到就问用户或排除该成员，不要用默认值填坑。六个 role 的对照表见 `qwen-image-refs`。

**第 0 步：确认工具在不在。** DSH 的工具表在会话创建时固定——插件升级/重启后已开的会话仍是旧表。先看本会话有没有 `qwen_generate_image`；没有就 `curl -s -o /dev/null -w "%{http_code}" <GUI>/api/qwen-studio/state` 探插件：200 = 插件在跑、本会话工具表旧（要新建会话）；非 200 = 插件没载入。判断与降级规范见 SKILL「先确认工具在不在」，**不要凭感觉说是"环境问题"然后自己拼载荷冒充工具调用**。

收到生图请求时，先用 [`skills/qwen-image/SKILL.md`](../../skills/qwen-image/SKILL.md) 的意图表定位路线，再回本文查命令骨架与参数。**不要从头试起，也不要混用两条路线的参数。**

**默认直接出图**：用户表达生图意图就直接提交，不要先反问参数、也不要用文字方案代替图片。参数只从插件里真实存在的资源与官方预设里选——先 `qwen_image_resources` 查真实 LoRA 与资源 ID，查不到的名字不许写进 `lora_paths`；用户直接给的参考图/LoRA 先用 `qwen_image_import` 导入（LoRA 用 `kind="lora"` + 本机 `.safetensors` 路径，≤2GB）再选。只有用户明确只要提示词文字、只讨论方案、或只检索已有图片时不生成。

本文是操作正本；更早的实验过程与历史数据在作者个人笔记里，**不在仓库和插件包内，Agent 不要去找也不要引用**。

> **关于本文里的 `mflux-generate-*` 命令**：它们是**复现实测数据用的参考命令**，把参数含义和起点说清楚而已。日常出图一律走 `qwen_generate_image` 等插件工具（有队列、进度、图库和参数校验）；只有用户明确要求、并在结果里标注“降级路径、未验证工具层”时，才可以直接跑这些命令。命令里的 `~/.dsh/qwen-studio/models/qwen-image-2.1` 是作者本机的 Turbo 权重路径（软链接），换机器要换成自己的模型目录。

## 全局前提（所有路线共用）

> 参数真值以 [`SKILL.md`](../../skills/qwen-image/SKILL.md) 为准；本表是速查副本，改参数先改 SKILL。

| 项 | 值 | 说明 |
|---|---|---|
| steps | **8** | 蒸馏模型的固定调度，调高是负收益 |
| guidance | **1** | Turbo 强制：传非 1 的值会被后端直接拒绝 |
| negative_prompt | **不传** | 本机 Turbo 的后端会直接拒绝负向词（不是“无响应”）；把想避免的内容改写为正面断言 |
| text_encoder | **full（默认）** | 完整 Qwen3-VL-8B（约 17.5GB）。中文提示词、画面里的文字/数字、要交付的定稿必须用它。`small`（Qwen3.5-0.8B + 158M text-fusion）峰值约省 5GB、更快，但**仅英文可靠、数字会错、细节下降**；`reference_mode=edit`、结构控制与局部重绘（蒙版）**被服务端强制成 full**（实测：small 在原生参考编辑下身份与细节劣化）。换档会重载模型，同一批任务必须同档。旧的「全局必带」结论已证伪 |
| 试稿分辨率 | 512×768（参考编辑的小图试验档） | 约 5 分钟/张；工具日常默认是 896×1216 纯文生图（约 5–6 分钟），别把两者混为一谈 |
| 生产分辨率 | 1536×2048 / 官方 9:16 **1536×2752** | 身份约 0.61；官方档本机约 **35–40 分钟/张**，勿默认 |
| 尺寸上限 | schema 256–4096、16 倍数；edit 要 **32 倍数** | 本机 24GB 真实可用上限约 6.5MP（**2560×2560**，纯文生图约 46 分钟）；**2720² 起 8 步采样完才在解码处显存不足而失败，白烧约 45 分钟**。edit/多图/ControlNet 的大尺寸未实测 |

`small` 档（`small_text_encoder=True`）**不支持** `auto_mask` / `enhance_prompt` / `verify`（源码强制互斥），但参考图与 LoRA 完全可用；默认 `full` 没有这个限制。

**生成必须串行，一次只跑一个。** 本机 24GB 统一内存装不下两个 edit（单张峰值约 13GB），并发会互相抢内存卡在早期步数——实测 4 个进程同时跑，两个卡在 2/8 步十几分钟不出图，看着像任务失败。这条**已在代码里强制**：服务端线程池固定 `max_workers=1`，`qwen_image_batch` 不再接受 `max_parallel`。队列容量上限 **100** 个未完成任务，满了立即拒绝并提示用 `qwen_image_jobs` 查看。要对比多个方案就一次性排进队列逐个跑，不要试图并发。

## 提示词写法（Turbo 实测与官方共识）

> 规则正本在 [`SKILL.md`「提示词写法」](../../skills/qwen-image/SKILL.md#提示词写法)；这里放对照样例与来源。

**不要写质量咒语。** 老 SD 时代的 `masterpiece, best quality, 8k, highly detailed` 在 Turbo 上**不提升质量、反而干扰理解**。官方模型卡示例里的 "8k" 只是描述性文字，不代表输出分辨率。要质感就写可见的东西：

```text
# 差
masterpiece, best quality, 8k, ultra detailed, beautiful lighting

# 好
restrained editorial photography, soft north-facing daylight,
matte highlights rather than glossy reflections, gentle shadows to the right
```

**否定式改肯定式**（负向词被后端拒绝，负面措辞在正面文本里同样让模型困惑）：

| 别写 | 改写 |
|---|---|
| `no text on the wall` | `a plain unmarked white wall with a smooth clean surface` |
| `no people in the street` | `an empty street, only pavement and shuttered storefronts` |
| `no clutter` | `a bare desk with a single ceramic cup` |

**多图序列三段式**（社区 25 张连续生成实测，角色不漂移）：

```text
[1 固定块]  容姿/发型/服装/基本调性 —— 所有图逐字相同，放最前
[2 可变块]  这一张独有的姿势/表情/道具/背景事件 —— 只改这里
[3 约束块]  光从哪来、前景背景关系、不要多余文字
```

固定块必须复制粘贴。`short black bob` 与 `chin-length dark hair` 对人同义，**对模型是两条不同指令**，会导致头发忽长忽短、成人忽变少女。**每张只改一个变量**，同时改多项会让脸和骨架崩。

**编辑时写清「改什么 + 保什么」**：

```text
Replace the red plastic chair beside the table with a simple bentwood chair
in honey-colored oak. Keep the table, room layout, camera angle, window light
and floor unchanged; preserve the chair's original footprint and keep all four
legs visible.
```

只说「让它更好看」模型无从下手；列出不变项才能把改动锁在局部。

**来源**：[官方模型卡](https://huggingface.co/Qwen/Qwen-Image-2.1-Turbo)（自然语言、8 步 schedule 内置、CFG=1）、[提示词指南](https://rottenwifi.com/how-to-write-prompts-for-qwen-image-2-1-turbo/)（六问清单、编辑保什么）、[25 张连续生成实测](https://note.com/relearningsquare/n/na164b9c4fc80)（三段式、每张一变量、禁咒语）。**这些是外部经验，本机未逐条复测**；与本机实测冲突时以本机为准。

## 配方速查

意图 → 模式 → LoRA 组合 → prompt 要点，**统一见 [`SKILL.md` 的「按意图选工作流」表](../../skills/qwen-image/SKILL.md#按意图选工作流)**。那里是唯一真相源，本文件不再维护第二份。

下面各「路线」只补充 SKILL 表里放不下的东西：命令骨架、参数起点、实测数据、失败模式与验收。

## 路线一：姿势 + 身份 + 全身（最常用）

**适用**：给了人脸参考，要指定姿势（含深蹲、举臂、盘腿、坐地、背影等极端姿势），要全身入画。有姿势图（骨架或真人姿态图）时用本节；只有文字描述姿势时，见本节末尾的降级写法。

**为什么不用 ControlNet**：`vnccs-pose` 在 `edit` 里对姿势控制力足够，而且 CN 通道从源码上就没有身份输入口。CN 变体没有 `--image-paths`，`_encode_prompt` 走的是 `QwenImage21PromptEncoder.encode(prompt, [], ...)`——**视觉槽位传的是空列表**，脸图喂进去也不参与编码。这不是参数问题，调 strength 或加 LoRA 都改不了，身份实测 -0.012 ~ -0.029。

### 图序铁律：姿势图放第一张（2026-11-27 实测）

`images[0]` 是 edit 的起点图（源码 `reference_image = ImageUtil.load_image(image_paths[0])`），它决定构图与姿势的基底；`images[-1]` 决定输出宽高比。**姿势图必须放第一张，脸图放它后面。**

同一 seed、同一 prompt、只调图序的对照：

| 图序 | 姿势 | 身份（ArcFace） |
|---|---|---|
| 脸图第一 | 姿势被起点图拉回，退化成默认站姿 | 0.665–0.734 |
| **姿势图第一** | **坐地、双手撑地，贴合骨架** | **0.787–0.799** |

图序放反**不报错**，是静默失败：看起来"骨架没生效"，实际是图被当成了要保留的原图。

```bash
mflux-generate-qwen-2.1-edit \
  --model ~/.dsh/qwen-studio/models/qwen-image-2.1 --quantize 8 \
  --image-paths <姿势图> <裁到只剩脸的正脸图> [可选: <身材/穿搭图>] \
  --prompt "Replace the pose of the woman in <image2> with the pose shown in <image1>. Keep her exact identity, face, hairstyle and skin tone from <image2>. <image1> defines only the body pose and limb placement; render a real person in natural clothing and studio light. <姿势文字>. <服装>. Full body in frame head to toe. Plain warm grey studio wall, soft even lighting. One single photorealistic photograph." \
  --lora-paths mva-angles.safetensors vnccs-pose.safetensors consistency-lora.safetensors \
  --lora-scales 0.6 0.5 0.5 \
  --steps 8 --seed <N> --width 512 --height 768 --output-resolution 512 \
  --output out.png
```

**prompt 三件事**：① 明确写"换 <image2> 的姿势为 <image1> 的姿势"；② 正面声明 `<image1>` 只提供人体姿势与肢体位置、渲染为真实人物与自然衣物（遵循正面表述，不堆排除句）；③ 仍要写一句姿势文字兜底（见下）。

**参数起点**（已收敛，不必再搜 LoRA）：

| 参数 | 值 | 依据 |
|---|---|---|
| mva-angles | 0.6 | 保证全身入画 |
| vnccs-pose | 0.5 | 0.5→0.720 / 0.3→0.390 / 0.7→0.461 |
| consistency-lora | 0.5 | 极端姿势身份崩的解法，最差从 0.038 提到 0.464 |
| `--strength` | 保持默认 1.0 | 0.5 会锁死源图构图、姿势失效；要用不低于 0.7 |

### 构图与全身入画：靠机制，不靠堆词

全身入画由三件事决定，**优先级从高到低**：

1. `mva-angles@0.6` —— 管全身入画 + 相机角度；**没有它，单图 edit 只出半身特写**，prompt 需以 `<mva> full body view.` 开头。
2. 画幅 —— 3:4 中档 `896×1216` 装坐姿全身本来就紧；换 9:16 中档 `768×1376` 纵向余量明显更足。
3. `images[0]` 的构图基底 —— 姿势图放第一张时它决定取景；坐姿骨架本身占满画面时，输出容易裁脚。

prompt 里最多保留原句 `Full body in frame head to toe.` 作兜底，**不要自造「相机后退多少」「脚下留多少地板」这类细节**：2026-12-04 本机实测，无 LoRA + cast 三图（人偶坐姿 / 近景脸 / 背影身材）+ `896×1216`，只写「全身可见」出图脚被裁（仅露一只鞋）；事后补自造句也无效，且该句全仓库无出处，会把机位与地面写死，和「一次只改一个变量」冲突。

**不许从配方里抽半句。** 本文件第 118 行那句 `Full body in frame head to toe.` 与紧随的 `Plain warm grey studio wall, soft even lighting.` 是同一条影棚全身像配方的整体。抽构图那半句搬进别的场景，会把影棚布景一起带进来；只需要构图约束时，用不含场景的那句本身，不要再补机位/地面描述。

**姿势文字仍需保留**：骨架定结构，文字兜底语义。实测去掉姿势文字后，编辑会把"坐姿骨架"理解成"抬腿"或退回站姿；两者同时给才稳。常见姿势（蹲/坐/举臂/背影）一句话够用，只在姿势罕见或模型理解错时才补关节角度、支撑面、手位置、相机朝向四要素。2026-12-02 本机 small 档同 seed 对照复现：三图参考 + 只写「follow `<image1>`」→ 正面站姿；同参数补「跪地、右手扶头、左手放左大腿」→ 跪姿完全复现。**图序对但姿势丢了，先查这句文字。**

**降级写法（没有姿势图时）**：去掉 `<姿势图>`，只喂脸图，把姿势完整写进 prompt。此时姿势精度靠文字，身份仍可用（0.665+），但极端姿势容易走形。

**稳定性**：温和姿势跨 seed 稳定（0.61–0.72）；极端姿势**必须带 consistency LoRA**，否则某个 seed 会崩到 0.038。

## 路线一附：三视图锁身份 + 身材（起步配置，未实测）

用正面、侧面、背面三张同角色图作为身份与体型参考。这是按 mflux 多图机制推出的起步配置，**本仓库尚无三视图的定量实测**（现有实测是「脸+身材+服装」三图，身份 0.509）；先小图验证再放大。

```bash
mflux-generate-qwen-2.1-edit \
  --model ~/.dsh/qwen-studio/models/qwen-image-2.1 --quantize 8 \
  --image-paths front.png side.png back.png \
  --prompt "Keep the exact same face, hairstyle, body proportions and overall physique of the character shown in <image1>, <image2> and <image3>. <然后写姿势/场景/服装>. Full body in frame head to toe. One single photorealistic photograph." \
  --steps 8 --seed <N> --width 512 --height 768 --output-resolution 512 \
  --output out.png
```

| 约束 | 值 | 说明 |
|---|---|---|
| 参考图张数 | **2–8**（复数参数） | mflux 自身上限 10，但插件参数层限制 8。**这是 `source_image_ids` 自身的范围，不是参考图门槛**：只参考 1 张时用 `source_image_id`（单数），两者互斥 |
| 引用格式 | `<image1>`…`<imageN>` | 带尖括号、无空格；mflux 会自动加同样格式的前缀 token |
| CN / 蒙版 | **禁止同用** | `edit` 与 `controlnet_image_id` / `mask_image_id` 从参数层互斥 |
| change_strength | 不传 | 原生参考编辑走完整采样 |
| size | 32 的倍数 | edit 硬要求，默认 896×1216 |

**风险**：三视图视角差异大时可能互相带入无关内容，不同参考图也会争夺「谁是主图」。建议先 512 宽小图试一张，确认脸与体型都对再放大；要更稳的身份锁定仍应训练角色 LoRA。

## 路线二：只要脸像

```bash
mflux-generate-qwen-2.1-edit \
  --model ... --quantize 8 \
  --image-paths <裁到只剩脸> \
  --prompt "<姿势>. <服装>. <环境>" \
  --steps 8 --seed <N> --width 512 --height 768 --output-resolution 512
```

**无 LoRA**，身份 0.531，是所有方案里最高的。参考脸必须裁到只剩脸——用整张竖屏截图实测 -0.025，还会带出参考里的配饰。

## 路线三：1:1 复刻现成照片的姿态

**身份必然丢**，这是通道限制。只在"姿势必须完全贴合"且能接受换脸时用。

```bash
# 1. 提骨骼（mflux 自带 OpenPose，qwen 变体未接 CLI，需 Python 直调）
~/qwen-studio-venv/bin/python ~/Documents/deepseek-harness/default-workspace/qwen-eval-tools/make_pose.py <真人姿态图> pose.png   # 脚本只在作者本机，不在插件包内

# 2. 喂 CN
mflux-generate-qwen-2.1-controlnet \
  --model ... --quantize 8 \
  --controlnet-image-path pose.png --controlnet-strength 0.5 \
  --prompt "<完整描述>" \
  --steps 8 --seed <N> --width 512 --height 768 --output-resolution 512
```

**要点**：
- 控制图有两类实测可用：**真人照片提取的黑底彩色 OpenPose COCO-18 骨架**，或 **黑底白线的边缘图**（Canny + 加粗，见 `qwen-image-craft`「ControlNet 骨架控制」）。手绘线稿、3D 人偶交给 OpenPose 提取的检出率是 **0%**——它是人体关键点检测器，不认线条画。
- **白底黑线**的线稿会把黑线画进衣服和腿（极性反了），整张作废；早期“灰度线稿一律崩成插画”的说法已被这条极性发现修正。
- strength 从 **0.45–0.5** 起测。
- 检出率 2.0–3.6% 属正常，低于 0.1% 说明输入不是真人照片。
- 只出身体关键点，**没有手部与面部**，手势复杂时用文字补。
- 没有真人姿态图时：先用路线一按文字生成一张，再提骨架。

## 路线四：纯文生图

```bash
mflux-generate-qwen-2.1 --model ~/.dsh/qwen-studio/models/qwen-image-2.1 --quantize 8 \
  --prompt "<五层骨架>" --steps 8 --seed <N> --width 1536 --height 2048 --output-resolution 1536
```

**五层骨架**：媒介体裁 → 结构约束 → 主体 → 环境与光 → 技术参数。编码器是 Qwen3-VL，写完整自然语言句子，不要堆 `8k/masterpiece` 标签。

**负面词改正面断言**：`anatomically correct hands, five fingers each`、`single <主体>, no duplicate`、`<物体> held naturally with no clipping`、`<材质> with real <物理属性>`。

**尺寸与耗时边界**（M3 / 24GB 实测，只作估计不是承诺；从核心技能搬来，那里只留判断）：

| 模式 | 尺寸 | 耗时 |
|---|---|---|
| 纯文生图 | 896×1216 | 约 5–6 分钟 |
| 纯文生图 | 1024×1280 / 2048² / 2560² | 约 6.2 / 22.6 / 46 分钟 |
| 纯文生图 | **2720² 及以上** | 8 步采样跑完后在 VAE 解码处显存不足而失败，**白烧约 45 分钟** |
| 参考编辑（多图 + LoRA） | 768×1376 / 官方 1536×2752 | 约 14 / 35–40 分钟 |

schema 放行到 4096 不等于能出图：总像素不要超过 `2560²` 的量，非方形按总像素折算；edit、多图与 ControlNet 的大尺寸未实测。详见 [FORK.md](../../FORK.md)。

## 路线五：风格化

纯文生图 + 风格 LoRA。实测 Clay-Sculpture-Style 的 sharp 从 227 降到 139（降幅 39%），确实生效；触发词影响小（37.74 vs 38.64）。

**铁律**：风格 LoRA **不叠加到身份路线**。附加任何非核心 LoRA 身份都降分：omni@0.3 → 0.582、natural-exposure@0.3 → 0.689、photo-aesthetics@0.3 → 0.695（基准 0.719）。要其他效果就另起任务。

## 路线六：换装

`edit` + 文字描述服装，身份 0.372，比 `outfit-swap` LoRA 更稳（该 LoRA 实测反而更差）。不喂服装图，文字写清裤型、贴合度、垂坠感。

## 路线七：换机位

`edit` + AnyAngle @0.8–1.0，prompt 写机位。身份 0.526，但机位跟随弱，需要文字配合。

## 路线八：多参考图

三图（脸 + 身材 + 服装）是当前最佳，身份 0.509，接近单图基准。

**四条硬条件**：
1. 每张图职责单一，prompt 用 `<image1> <image2> <image3>` 明确指代。
2. **脸图放第一张**（`images[0]` 是 edit source 决定 blend 起点，`images[-1]` 决定宽高比）。图序反转会带出斜挎包。**例外**：这一条只适用于"没有姿势图、靠文字定姿势"的场景；一旦要按姿势图复现姿势，姿势图必须占第一张，脸图顺延（见路线一「图序铁律」）。
3. 脸图裁到只剩脸。
4. **每张图都要先裁掉无关配饰和背景**（“串味” = 参考图里的无关物件被带进结果）。串味来源常不是最显眼那张——实测背带来自身材图而非服装图。

**串味处理**（把无关物件带进结果时）：裁切优先，把配饰连同背景一起裁掉。**提高 output_resolution 完全无效**（仍有包，多涨 7GB 显存）。**不要手绘色块覆盖**，会让形状更明显。服装图可取一块干净布料纹理平铺。

**拼图法不可用**：三图拼一张会被当成"一张有三个人"，脸部出现拼贴痕迹（0.428）。

## 路线九：局部重绘

蒙版局部重绘运行在 ControlNet-Union 变体上（CLI 对应 `--image-path --mask-image --controlnet-image-path`；插件里传 `source_image_id` + `mask_image_id` 即可，控制图可选），需要 Union 权重。该变体**无身份参考**，会破坏身份（22 岁 → 40 岁）。只修背景/衣物/道具，**绝不重绘人脸**。

## 路线十：固定角色 / 分组复用（cast）

**一个分组 = 一个主体的全部素材**（3 张脸 + 2 张身材 + 1 个场景），组内按 role 分桶。

```text
qwen_image_cast(action="create", label="角色A")
qwen_image_cast(action="add", name="角色A", role="face",  asset_ids=[F1,F2,F3], tags=["特写"])
qwen_image_cast(action="add", name="角色A", role="body",  asset_ids=[B1,B2],     tags=["全身"])
qwen_image_cast(action="add", name="角色A", role="scene", asset_ids=[CAFE],      tags=["咖啡店"])

qwen_generate_image(cast="角色A", prompt="她靠窗坐着。")
qwen_generate_image(cast="角色A", pose="坐姿库", roles=["face","body"], prompt="……")
```

**两层标签体系**（构建提示词的关键）：

| 层 | 取值 | 作用 |
|---|---|---|
| `role` 角色 | 预设闭集：pose/face/body/outfit/scene/style | **决定提示词句式**（脸→match exactly，身材→copy proportions，场景→background per） |
| `tags` 标签 | 自由文本 | **只给人检索**，绝不进提示词 |

role 必须闭集：AI 要知道「这张图驱动哪句约束」才能构建提示词。tags 必须自由：你要能表达「这是她的纹身特写」。

**图序固定** `pose → face → body → outfit → scene → style`，姿势必须在 `<image1>`。

**跨分组按角色拼**：`cast="B:face"` + `extra="A:body|pose"` → `<image1>=pose(A) <image2>=face(B) <image3>=body(A)`。不带 `:role` 时主分组先占满每个角色，另一组的同角色图会被跳过。

**每角色默认取 1 张**（`per_role` 调高，8 张总上限）。同角色多张对一致性无帮助，只会挤掉其它桶。

**写 prompt 用 `{{face}}` / `{{body}}`**，不要写死 `<imageN>`——组合一变编号就位移，且**不报错，只会静默带入无关内容**。

**核对素材**：`resolve` 输出每张图的 `kind`、尺寸、标签。`role` 与 `kind` 多对多、不硬校验，但 `pose` 最好用 `control`，`face` 要挑脸占比大的图（全身照当 face 锁不住身份），`mask` 不该进分组。

**排错**：**不强制角色齐全**，单角色分组合法，需要时用 `roles=...` 组合别的分组补足。`check` 只报真问题：资源已删除、超张数、`pose` 用了非骨架图。**同一张脸可跨多个分组复用**（同人不同身材/场景），不报警。`where asset_id=...` 反查引用，**删资源前先查**。

## 评测

评测脚本：`qwen-eval-tools/eval_std.py`（五个子命令，标准实现，零自造系数）。

| 维度 | 方法 | 命令 | 备注 |
|---|---|---|---|
| 身份 | ArcFace/InsightFace buffalo_l 余弦 | `identity <结果> <参考脸>` | >0.40 同一人 / 0.28–0.40 可疑 / <0.28 不同人 |
| 姿态 | COCO OKS | `pose <结果> <真值图>` | 自比 1.0 / 同姿势 >0.90 / 不同 <0.70 |
| 质量 | BRISQUE | `quality <结果>` | 越低越好，常见 20–50 |
| 有参考质量 | SSIM / LPIPS | `quality_ref <结果> <参考>` | SSIM 越高、LPIPS 越低越像 |
| 比例 | MediaPipe 33 点 + InsightFace 106 点 | `body <结果>` | 仅 A/B 比较，不能换算厘米 |

**必须目视**：极端姿势、多参考图、主观审美、姿势准确度。量化与目视冲突时**先怀疑算法**——自造指标曾给出与目视相反的结论，已全部废除。

## 失败模式

| 症状 | 根因 | 对策 |
|---|---|---|
| 脸完全不像 | 参考图里没脸/脸太小 | 裁到只剩脸，先跑人脸检测 |
| 姿势丢（变站姿） | 姿势图放在了脸图后面，被当成了要保留的原图；或只给骨架没写姿势文字 | 姿势图挪到第一张；同时补一句姿势描述 |
| 明明给了骨架却没生效 | 图序反了，静默失败不报错 | 按路线一「图序铁律」把姿势图放 `images[0]` |
| 画风变线稿/3D 白模 | 用灰度线稿当控制图 | 换 OpenPose 彩色骨架 |
| 带进杂物 | 参考图里有该物件 | 逐张裁干净，提分辨率无效 |
| 头变大/胯变低 | 写了胯部描述或数字约束 | 删掉所有胯部描述，只留软描述一句 |
| 腰过细呈漏斗 | 用了 `narrow`/`slim` | 改写成缓坡描述 |
| 换 seed 后身份崩 | 极端姿势通道竞争 | 加 consistency LoRA @0.5 |
| 加新 LoRA 后身份变差 | 稀释身份通道 | 移除，另起任务 |
| 皮肤发霉/脏污感 | 步数被调高或 LoRA 过强 | 回 8 步，降强度 |
| 输出锁死源图构图 | edit `--strength` 降到 0.5 | 保持 1.0，不低于 0.7 |
| 脚被裁 / 只出半身 | 缺 `mva-angles`；或 `images[0]` 是占满画面的坐姿骨架；或 3:4 画幅太窄 | 上 mva 0.6 并以 `<mva> full body view.` 开头；或换 9:16 `768×1376` |
| 补了「相机后退/脚下留地板」反而更僵 | 自造构图细节句，把机位与场景写死 | 删掉自造句，改回机制 + 原句 `Full body in frame head to toe.` |

## 已证伪的路径

| 想法 | 结论 |
|---|---|
| CN 出图后用 edit 换脸 | 第二段会把脸重新生成 |
| 用基础模型 CFG 提参考权重 | 本机无权重，Turbo 强制 guidance=1 |
| 训练角色 LoRA | 模型无 `training_adapter` |
| 极端姿势必须靠 CN | 已推翻，双 LoRA + 文字即可 |
| CN 加脸图能同时锁姿势和身份 | 推翻，源码视觉槽位传空列表，CN 无任何身份输入口 |
| 骨架图放哪都不影响 | 推翻，放第二张会静默失效；必须放 `images[0]`（2026-11-27） |
| 多图必然稀释身份 | 有限条件成立：三图 + 双 LoRA 可用 |
| 提分辨率消除串味 | 完全无效，只涨显存 |
| 拼图法做多参考 | 脸部出现拼贴异物 |
| 完整四层身形锚点 | 反而恶化胯位 |
| 胯位空间参照（hand's width below waistline / wide rather than tall） | 同 seed 实测胯最宽点 0.48→0.53、腰收成沙漏；默认不写胯（2026-12-08） |
| 只写「最宽点在高位」就能修好臀部 | 只修位置不修长度：座部从腰头往下拉成垂直长条，观感臀部很长、大腿显粗。必须同时给纵向锚点（2026-12-07 同 seed 实测） |

## 资源库 LoRA 表（作者本机 2026-11-27 核实的 9 个）

> 现在每个 LoRA 旁边都有同名 `.json` 说明文件（见 [LORA-METADATA](../LORA-METADATA.md)），Agent 通过 `qwen_image_plan(action="resources")` 读取；这张表是这些说明的实测来源。

这张表只覆盖当时核实的 9 个；之后资源库又加了别的 LoRA（如 `character-sheet-qwen21-edit`、`clay-style` 等），**没有实测记录的 LoRA 不在这张表里，不要套用表内强度**，实际有哪些以 `qwen_image_resources` 的返回为准。用表内 LoRA 前先看这张表。**三项缩放是起点不是定值**，按任务调；但触发词和「能不能配这个路线」是硬约束，不要自行发挥。

### 一、主方案三件（姿势+身份路线，只有这三个该一起用）

| 文件 | 内嵌名 | 作用 | 强度 | 说明 |
|---|---|---|---|---|
| `mva-angles.safetensors` | qwen21_multiple_angles_v2 | **管全身入画 + 相机角度** | 0.6 | 没有它，单图 edit 只出半身特写。prompt 需以 `<mva> full body view.` 开头 |
| `vnccs-pose.safetensors` | VNCCS_QI2_PoseStudioV2 | **执行文字描述的姿势**，含深蹲/举臂/盘腿 | 0.5 | 实测 0.3→0.390 / 0.5→0.720 / 0.7→0.461，0.5 最优，不必调高 |
| `consistency-lora.safetensors` | qwen21_consistency_v1 | **抑制换姿势/换 seed 的身份漂移** | 0.5 | 极端姿势必带。举臂 seed333 从 0.038 救到 0.464，无它该 seed 直接崩 |

**禁忌**：三件之外不要再加任何 LoRA。实测附加非核心 LoRA 身份全部降分（见下）。

### 二、风格类（纯文生图用，禁止叠加到身份路线）

| 文件 | 出处 | 作用 | 触发词 | 强度 |
|---|---|---|---|---|
| `turbo8_lora_step2500.safetensors` | [chriswritescode/Turbo8](https://huggingface.co/chriswritescode/Turbo8-LoRA-Qwen-Image-2.1) | **8 步蒸馏**（DMD2 + 轨迹回归），rank 128。同时是**皮肤质感来源**：0.5 时出雀斑与毛孔，1.0 会严重发霉 | 无 | 0.3–0.5（**不要用 1.0**） |
| `anything2real.safetensors` | 内嵌名 anime2real | **去二次元感、增真实感**，毛孔雀斑最自然 | 无 | 0.3 |
| `photo-aesthetics-v2.safetensors` | [SimpleTuner/photo-aesthetics-v2](https://huggingface.co/SimpleTuner/Qwen-Image-2.1-LoRA-photo-aesthetics-v2) | **边缘锐利通透**，产品/建筑/杂志硬照。5 万步、rank 32 | 无 | 0.5（官方 1.0） |
| `casual-phone-photo.safetensors` | [19nbrown/casual-phone-photo-style-lora](https://huggingface.co/19nbrown/qwen-image-2.1-casual-phone-photo-style-lora) | **最平滑干净的网红脸**（grain 2.34，全场最平滑）。126 图、rank 32 | **`lbxstyle`（必需）** | 官方 0.8；本机预设用 0.5 |

**`casual-phone-photo` 必须在 prompt 里写 `lbxstyle`**，否则风格不激活——等于白挂。插件不会自动注入，**由 Agent 在写 prompt 时手动加上**（例如 `lbxstyle, 一个女生的日常自拍…`）。这是表内 LoRA 中唯一需要触发词的一个；用表外 LoRA 先看它的模型卡有没有触发词。

内置三个风格预设就是这几个的组合：

| 按钮 | 组合 |
|---|---|
| 纪实真实 | turbo8@0.5 + anything2real@0.3 |
| 商业锐利 | turbo8@0.3 + photo-aesthetics@0.5 |
| 干净美颜 | turbo8@0.5 + casual-phone@0.5（**预设不含 `lbxstyle`**，用它要自己补触发词） |



### 三、专项用途

| 文件 | 内嵌名 | 作用 | 强度 | 建议 |
|---|---|---|---|---|
| `anyangle.safetensors` | QI2.1_AnyAngle | **只换相机角度**，比 ControlNet 轻 | 0.8–1.0 | 身份 0.526，机位跟随弱，需文字配合 |
| `outfit-swap.safetensors` | qwen21_outfit_v1b | 换装专用 | — | **不推荐**：身份仅 0.372，且需第二张服装图。用文字描述服装更稳 |

### 四、附加 LoRA 的降分实测（为什么不许叠）

在双 LoRA 基准（0.7192）上再加一个 @0.3：

| 附加项 | 身份 |
|---|---|
| 基准（mva + vnccs + consistency） | **0.719** |
| + photo-aesthetics@0.3 | 0.695 |
| + casual-phone@0.3 | 0.694 |
| + anything2real@0.3 | 0.690 |
| + natural-exposure@0.3 | 0.689 |
| + omni-lora@0.3 | 0.582 |

**全部降分**。要别的效果就**另起一个任务**，不要在同一张图上既要身份又要风格。

## 降级链路（维护者参考，仅当用户明确要求时使用）

技能里的“降级链路”指绕过插件工具、直接向本机后端提交任务：`expandCastArgs`（展开分组）→ `generationPayload`（组装载荷）→ `POST 127.0.0.1:19388/v1/jobs`（请求头 `Authorization: Bearer <state/api-key 的内容>`），并需要手动启动 `backend/server.py`。它**跳过**了工具层的参数校验、进度卡片、附件回传和图库入库，所以结果里必须标注“降级路径、未验证工具层”，不能当作工具已验证。平时不要用，也不要凭记忆拼载荷。
