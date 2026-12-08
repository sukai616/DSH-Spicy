---
name: qwen-image-craft
description: Qwen 图像创作细节手册：身形与比例的提示词写法、姿势与相机角度控制（edit + LoRA、图序规则）、ControlNet 骨架与边缘图、三视图锁身份、本地评测栈。先加载 qwen-image 的工具与参数规则，需要这些细节时再加载本技能。
whenToUse: 用户要求指定姿势或相机角度、控制身形与腰臀腿比例、用 ControlNet 复刻姿态、用三视图锁身份，或要对结果做身份/姿势/比例的量化评测时，在 qwen-image 之后加载。普通出图、导入、预设、批量、队列不需要它。
---

# 图像创作细节（qwen-image 的补充）

> 工具调用、本机 Turbo 参数真值、意图表和 LoRA 组合以 `qwen-image` 技能为准，本文只补**怎么写提示词、怎么选姿势路线**。命令骨架与实测数据在 [`docs/recipes/workflow-routing-v1.md`](../../docs/recipes/workflow-routing-v1.md)。
> 下文的数字（身份分、强度、耗时）都是作者在 M3 / 24GB 上的实测，换素材和换硬件只作起点；没标“实测”的是推断。
> **术语**：CN = ControlNet；“本机”指本机 MLX 模式（`mode=local`），定义见 `qwen-image`。
> **适用范围**：「身形与比例提示词」一节是按成年女性的人体轮廓写的（hips / waist / seat 等词），其他体型或对象没有实测，不要套用，按“参考图读到什么写什么”处理。`East Asian features` 之类的具体五官词只是示例，按素材替换。

## 本地辅助脚本（不在插件包内）

提骨架（`make_pose.py`）和评测（`eval_std.py`）是作者本机的辅助脚本，依赖 InsightFace、MediaPipe 等额外包，**不随插件分发**。约定两个环境变量：`QWEN_PY` 为装好依赖的 Python 解释器，`QWEN_EVAL_TOOLS` 为存放这些脚本的目录。**任一未设置或文件不存在，就如实告诉用户“当前没有这套脚本”**，改用 `qwen_image_score` 加目视，不要去网上拼一套替代。它们只处理图片、不生成图片，不属于“用脚本代替插件出图”。

## 身形与比例提示词

身形不要靠形容词堆（`curvy`、`full`、`slim`），要用**比例关系**锚定。这里是速查；更完整的推导在作者个人笔记的 SOP 里，**不在本仓库和插件包内，Agent 不要去找也不要引用**。

**四层锚点，缺一层就出问题**：

```
① short torso with long legs — legs take up more than half her standing height
② the widest point of her hips peaks immediately below the waist, then narrows
   toward the knee
③ the waist is full and soft rather than narrow, about 40 percent of the hip width
④ its fullness continues smoothly into the thighs rather than stopping abruptly,
   so the lower body reads as one continuous shape
```

> **使用提醒**：这四层是几轮迭代叠出来的检查清单，不是可整段粘贴的模板。第②层里的 `immediately below the waist` 已被下文证明会漂移，胯位以下文「胯位用空间参照」为准；`docs/recipes/workflow-routing-v1.md` 的「已证伪」表也记录过“完整四层锚点整套堆叠恶化胯位”。要用就逐层取需要的，并核对输出，不要一次全写。

**第 ③ 层最容易写反**：`narrow waist` + 比值 0.63 会把腰压成细瓶颈，与饱满的臀并列就是网红漏斗型——这正是“腰和臀不协调”的来源。参考图实测腰臀比是 **0.42**（不是 0.63），腰约占臀宽 40%。模型对 `narrow` 是强执行的，写窄就真窄；要协调，腰就不能是全身最细的点。补否面约束：

```
with no pinch or cinch at any point
so waist to hip is a gentle continuous slope rather than a sharp hourglass break
```

第 ④ 层最容易漏。它是“臀部臃肿但其他地方太骨感”的唯一成因——模型把臀和腿当两个独立部件渲染。

**体量双向**：只写 anti-wasp 会塌成偏瘦；只堆 soft belly 会出孕肚/ bloating。以下反差锚点（与 `ROLE_TEMPLATE.body` 一致）是本机针对身形漂移实测有效的**特例**；日常背景/UI 干扰仍遵守 `qwen-image` 与 `qwen-image-refs` 的正面表述原则，不要把 `NO ...` 泛用到场景排除：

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

**「最宽点在哪」和「座部多长」是两个独立维度，只写前者会让座部纵向拉长**（同 seed 实测，数据见 workflow-routing 的失败模式表）。只写 `widest point sits high, right under the waistband`，模型会把最宽点抬到位、却把座部从腰头往下拉成一条长条，观感是「臀部很长 + 大腿显粗」。必须**同时给纵向长度**，用横向/纵向对偶或「无下垂」直接禁掉：

```
✅ Her seat is short and compact vertically, no long drop, just a round wide
   curve right under the waistband
✅ Her hips read as wide rather than tall: the curve is broad side to side and
   short top to bottom, no elongation down the back of the thigh
✅ short vertical seat depth, bottom line high
❌ the widest point of her hips sits high   （只给位置，座部照样拉长）
```

三句实测均有效，`wide rather than tall` 的横向最舒展；同一提示词出 3 张里 3 张纵向都缩短。反面词 `very round full seat` 只给体积不给位置，和「只给位置不给长度」是同一类错误的两个方向，要一起避开。

**视角**：侧面/斜侧 45–60° 才看得出翘；正后方只看得到宽度，**拍翘不要用正后方**。

**必须 `full body in frame head to toe`**——裁到膝盖以上，所有纵向比例失效。

**实测基准**（653×979 街拍）：腰在 39% 图高、臀最宽 53%、腰/臀 0.63、臀/大腿单侧 2.5。大腿过细必然出现拼接感。注意这里的 0.63 与上文第③层的 0.42 来自不同的图和量法，**数字不能互换，也不要把任何单个比值写进 prompt**（硬数字会出夸大沙漏，见永久禁用词），只用空间描述。

## 姿势与角度控制（图像编辑路线）

**换姿势和换角度属于图像编辑问题，不应只当成提示词问题来看。** 用文字写"坐在巷子里、双手后撑"，模型只能猜；给一张图让它照改，姿势才能精准贴合。

**两个已验证可用的 LoRA（PEFT 格式，mflux 原生可读）**：

| LoRA | 文件 | 用途 |
|---|---|---|
| AnyAngle | `anyangle.safetensors` | 相机角度变换 |
| VNCCS PoseStudio | `vnccs-pose.safetensors` | 姿势迁移 |

**VNCCS 的指令格式**（注意 `<image1>` / `<image2>` **无空格**，与 `qwen-image` 规则一致）：

```
replace the pose of <image2> with the pose of <image1>. keep the character of <image2>
```

`source_image_ids = [姿势图, 角色图]` —— **顺序反了不报错，但脸会朝错方向**，是静默失败。

**CLI / edit 路线同理，且这是最容易被漏掉的一条**（本机实测）：`images[0]` 是 edit 的起点图，姿势图必须在第一位、脸图顺延。同 seed 同 prompt 只调图序，脸图在前时姿势退化成默认站姿（身份 0.665–0.734），姿势图在前时姿势贴合、身份反而更高（**0.787–0.799**）。给骨架却"没生效"、或姿势莫名变成站姿，先查图序，不要先去调 LoRA 强度或 strength。

**骨架图不必是真人照提取的才能用**：手绘图、3D 人偶这类**线条画**做 OpenPose 检出率 0%（它是关键点检测器），但把这类图**整张当作 edit 的参考图**直接喂进去是有效的——本机实测用自绘彩色骨架作 `<image1>` 成功复现坐姿。前者是"提关键点喂 CN"，后者是"整图喂视觉编码器"，是两条不同的通路，不要混为一谈。

**喂给 `controlnet_image_id` 的控制图，有两类实测可用的输入**（均须自己先做好再 `qwen_image_import(kind="control")`，插件不会替你提取）：

1. **真人照片提取的 OpenPose 彩色骨架**（黑底、彩色关节与肢体连线）。本机实测：彩色骨架 @0.5 在深蹲、举臂、盘腿、背影上全部正确。
2. **黑底白线的边缘图**（Canny + 加粗，做法见下节「ControlNet 骨架控制」）。本机反相实测 @0.5 最佳。

**不可用的输入**：手绘线稿、3D 人偶渲染图交给 OpenPose 提取的检出率是 **0%**（它是人体关键点检测器，不认线条画和美术模型）——所以不能"先画个人偶再提骨架"。**白底黑线**的线稿会把黑线画进衣服和腿，整张作废。线稿类输入出问题，原因在极性和强度，不在“线稿”本身。

提骨架用 mflux 自带的 OpenPose（qwen 变体没接 CLI，需 Python 直调）。脚本在**本机作者工作区**的评测工具目录里，**不在插件包内**，换机器需自备：

```bash
$QWEN_PY "$QWEN_EVAL_TOOLS/make_pose.py" <真人姿态图> pose.png
```

输出黑底彩色 COCO-18 骨骼，直接喂 `controlnet_image_id`。检出率 2.0–3.6% 属正常；低于 0.1% 说明输入不是真人照片。它只出身体关键点，**没有手部与面部**，手势复杂时用文字补。

手上没有真人姿态图时：先用 `edit` + 双 LoRA 按文字生成一张姿势正确的图，再从那张图提骨架。

**双图 + LoRA 约 20 分钟**，正好卡在工具 20 分钟超时边界：提交后立刻用 `qwen_image_jobs` 轮询，别等工具返回。

**判断双图任务是否失败**：双图 + LoRA 实测可以成功（约 1198 秒），长时间无输出也可能只是撞上后端按需重启的窗口期。判定失败要看三项：进程是否存在、`images/` 有无新目录、`job.json` 的 `status`。

**推荐流程**：①文生图出一张满意的基础人物 → ②换角度用 AnyAngle @0.8–1.0 → ③换姿势用 VNCCS @0.5 → ④整批共用同一 seed 以便归因。

**VNCCS 强度实测**：0.5 最优（身份 0.720），0.3 降到 0.390、0.7 降到 0.461。强度只影响姿势执行力度，不是越高越好，**0.5 最均衡，不必调高**。

## ControlNet 骨架控制（1:1 复刻现成照片的姿态）

**先看结论：ControlNet 不是"姿势精确的唯一办法"。** 本机实测表明——`edit` + `vnccs-pose` LoRA + 具体姿势文字，在深蹲、举臂、盘腿坐地、背影站姿上**姿势全部正确，且同时锁住身份**（身份 0.51–0.72）。CN 的价值是别处：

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

**极性铁律**：喂**白底黑线**会把黑线画进衣服和腿，整张作废——这不是强度问题，是极性反了。**黑底白线**才干净。

**strength 分界（反相线稿实测）**：0.9 照抄彩色人偶 / 0.65 姿势对但脸漂 / 0.55 稳 / **0.5 最佳（首选）** / 0.45 姿势仍准且文字权重更高 / 0.4 文字权重最大。提示词用正面质感描述（`real human skin texture, natural woven fabric, candid live-action photograph, clean photorealistic surfaces`）；脸要稳再补具体五官（`soft rounded East Asian features, dark almond eyes, small straight nose, full lips`），**不要**指望第二段 edit 换脸——脸已对时那是空转，输出≈输入。

**身材比例**：strength 0.4 时文字生效。蹲坐姿势下**不要写“躯干要短”**——问题在腿被画小。改写成 `extremely long limbs, even folded they fill almost half the frame height, torso less than a third`（躯干/腿从 1.6 降到 1.1）。

**inpaint 与 ControlNet 同时用**：后端校验现在放行 `source_image_id` + `mask_image_id` + `controlnet_image_id` 的组合（带原图的 ControlNet 必须有蒙版），但本文没有这个组合的实测记录，先小图试。早期靠 CLI（`mflux-generate-qwen-2.1-controlnet`，`--base-model qwen-image-2.1-turbo-controlnet-union`，`--no-bake-lora`，约 3 分钟/张）才能做到，那只是实验手段，**不能拿来替代工具出图**，除非用户明确要求并按降级规则标注。

**跨图换脸在本机基本走不通**：`edit`+`mask` 互斥、CLI inpaint 无第二参考图、ControlNet+`edit` 互斥、粗贴脸会被 inpaint 重绘、mask 保脸挡不住 ControlNet。训练角色 LoRA 理论上能解（15–30 张同角色图），但**当前 MFLUX 的 Qwen 2.1 变体没有 `training_adapter`，本仓库未验证过任何训练路线**；需要时只能在别的训练框架里另行验证，不要把它当成已有方案告诉用户。

**视角指令在 edit 模式下无效**——参考图朝向主导输出，要换角度用 AnyAngle 或 ControlNet。

### 姿势任务的决策顺序（选最佳实践用这个）

| 需求 | 走哪条 | 为什么 |
|---|---|---|
| 指定姿势（含深蹲/举臂/盘腿等极端姿势）+ 脸也要像 | **`edit` + 三 LoRA（mva@0.6 / vnccs@0.5 / consistency@0.5）+ 文字姿势** | 实测姿势全部正确且身份 0.51–0.72，是当前首选 |
| 1:1 复刻某张现成照片的姿态 | **OpenPose 彩色骨架 + CN @0.5** | 姿势最贴合，但**身份必然丢**（无 `--image-paths`） |
| 只要脸像，姿势随意 | `edit` 单图，**无 LoRA** | 身份 0.531（单批对照，不与其他批次横比） |
| 只换相机角度 | AnyAngle LoRA @0.8–1.0 | 比 CN 轻，机位跟随弱需文字配合 |
| 已有图只想微调局部（背景/道具） | mask 局部重绘（需 ControlNet Union 权重，约 7GB；不确定是否已下载就先小图试） | 不与 CN 同用；**破坏身份，不可换脸** |

**姿势文字怎么写**：关节角度、支撑面、手的位置、相机朝向四要素。但深蹲、盘腿、举臂这类常见姿势，**一句具体姿势名加关键肢体位置就够**（实测 0.668 vs 四要素详细版 0.663，无差别）；“笼统”指不必写满四要素，**不是可以不写**——`qwen-image` 的「姿势硬规则」仍然要求必须有一句与骨架一致的姿势文字。只在姿势罕见或模型理解错时才补四要素。

**已知不可行**（别浪费时间重试）：`edit` + `mask`、`edit` + `controlnet`、`edit` 多图 + `mask`、CLI inpaint 找第二参考图、粗贴脸后 inpaint 保脸、mask 保头挡 CN。

### 三视图锁身份 + 身材（起步配置，未做定量实测）

用正面、侧面、背面三张同角色图作为身份与体型参考：

1. 三张图先各用 `qwen_image_import(kind="source", path=...)` 导入，拿到真实 ID。
2. `qwen_generate_image` 传 `source_image_ids=[正面, 侧面, 背面]`、`reference_mode="edit"`、`scheduler="linear"`，size 用 32 的倍数（默认 `896x1216`）。
3. prompt 明确写三张图的角色归属与要锁的维度，例如：
   「保持 <image1>、<image2>、<image3> 中同一角色的脸、发型、身体比例与整体体型完全一致；<然后写想要的姿势/场景/服装>」
4. 不要再传 `controlnet_image_id` / `mask_image_id` / `change_strength`。

**注意**：这是按机制推出的起步配置，本仓库**尚无三视图的定量实测**（现有实测是「脸+身材+服装」三图，身份 0.509）。三视图可能因视角差异互相带入无关内容，建议先小图试一张确认再放大；要更稳的身份锁定仍应训练角色 LoRA。

## 标准评测栈（本地脚本）

插件自带的 `qwen_image_score` 只做基础统计。需要**有公开标准依据**的量化时用本地评测栈。**它不在插件包里**：脚本只存在于作者这台机器的工作区目录，依赖 InsightFace、MediaPipe 等额外包；换机器或目录不存在时，如实告诉用户“没有评测栈”，改用 `qwen_image_score` 加目视，不要去网上拼一套替代。它只读图片、不生成图片，不属于“用脚本代替插件出图”：

```bash
$QWEN_PY "$QWEN_EVAL_TOOLS/eval_std.py" <命令> <图> [参考]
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

