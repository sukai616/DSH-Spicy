---
name: qwen-image-refs
description: Qwen 图像读图与参考图手册：任何需要“看懂一张图”的场景（查看或确认素材、检查和对比生成结果、描述图里有什么）的沙箱读图做法，读图补提示词（逐个 role 写实际观察而非泛化描述、UI 截图与遮挡处理），以及搜索参考图并导入后做图生图/原生编辑。先加载 qwen-image，需要读图或用到参考图时再加载本技能。
whenToUse: 任何需要“看一张图”的时候都加载：用户给了参考图、附件或本机图片；要查看、确认或认可素材；要检查、对比、评价生成结果；要描述图里有什么；要核对角色或分镜是否一致；要按图改图、保脸、换装、换姿势、多图参考或固定角色出图；或要求上网找参考图并生成。在 qwen-image 之后加载。纯文生图且不需要看任何图时不需要。
---

# 参考图：读图、搜图、导入（qwen-image 的补充）

> 工具调用和本机 Turbo 参数真值以 `qwen-image` 为准，本文只写**怎么读图、怎么把图送进工具**。

## 先看这个：怎么把图“看到”（任何读图场景）

- **刚生成的图**：`qwen_generate_image` 返回的图片附件直接在对话里看，不需要复制。
- **其他所有图**（资源库的素材、历史任务的输出、用户给的本机文件）：**先复制到当前工作区或系统临时目录，再读复制品，不要先试直读**。图库里素材在 `<localMfluxDirectory>/assets/images/<assetId>/image.png`，任务输出在 `<localMfluxDirectory>/images/<任务ID>/image.png`。
- **即使宿主的文件策略显示 `danger-full-access`，`read_image` 仍走另一套访问控制**，会拦图库路径，报错形如 `xx is a private Bot, and other Bots cannot reach its files`。那不是图坏了，也不是你没有视觉能力，更不要因此去怀疑文件策略，直接复制再读。
- **“认可素材”是用户的动作**：看完后把你观察到的内容写出来，请用户确认；不要因为素材“已经在某个分组里”“以前用过”就自行宣布通过。

## 参考图合规处理（出图前必做）

参考素材经常不是「干净的人像」：社交平台截图带搜索框、点赞数、定位、作者名；对镜自拍的脸被手机挡住；穿搭图的「身材」其实只有半身。

<!-- rule: refs-crop-first -->
**先裁掉，再写 prompt——不要靠 prompt 排除干扰。**

外部实测（[editing-guide](https://github.com/gupsammy/claudest/blob/main/plugins/claude-content/skills/generate-image/references/editing-guide.md)、[ComfyUI Qwen-Image-Edit 文档](https://gaodong.ai/en/comfyui/2-models/03-qwen-image-edit)）指出两条与本机实践冲突、但逻辑成立的结论：

1. **排除式措辞会把干扰元素拉回注意力。** 写 `ignore the phone`、`No UI overlay, No watermark, No logos` 等于点名它们。正确做法是**只说要用的**，没说到的部分模型会当作环境。
2. **输入图过大会降质。** 官方建议参考图压到**约 1MP**；2048² 级别会明显降低输出质量。

所以处理顺序是：**裁到目标区域 → 压到约 1MP → 再写 prompt**。物理上不在图里的东西，不需要任何一句话去压制。

### 三步处理

**第 1 步：裁掉干扰。** 用 `qwen_image_inspect` 的 `crop`（0–1 比例，左上角原点）：

```js
// 抖音截图只要脸：切掉顶部搜索栏、右侧图标、底部评论
qwen_image_inspect(id=FACE_ID, crop={left:0.16, top:0.20, right:0.82, bottom:0.60}, max_side=1024)
// → 1224×2688 (3.29MP)  变成  770×1024 (0.79MP)，UI 全部消失
```

裁完**必须 `read_image` 确认**：脸有没有切到、还残留什么。不满意就调比例重来，原图不动。

**第 2 步：压到约 1MP。** 同一个调用里传 `max_side`（通常 1024）。原始大图直接喂进去会降质，这是官方结论。

**第 3 步：写 prompt 时只列要用的。** 裁干净之后，prompt 只需说明「从 `<imageN>` 取什么」：

```text
# 好：只列取用范围
Image 2: use only for the face — bone structure, eyes, lips.
Image 3: use only for the garment — collar, sleeve length, fabric.

# 差：列了一堆要忽略的（会把这些拉回注意力）
Image 2: use the face. Ignore the UI, ignore the watermark, no text, no logos.
```

### 裁不掉的干扰，改用正面替代

有些干扰裁不掉（比如对镜自拍挡住了脸、背景里站着别人）。这时**不要写「忽略它」**，而是把注意力引到别处：

| 干扰 | 别写 | 改写 |
|---|---|---|
| 对镜自拍挡脸 | `ignore the phone` | `use only its clothing`（其余不提） |
| 背景有路人 | `no people` | 说明背景来自哪张干净的图：`background from <imageN>` |
| 画面有杂物 | `no clutter` | `a plain unmarked wall behind her` |

**用构图让干扰物理上不可能出现**（比禁止更可靠）：想要手腕特写不出现裤子，不是写 `no trouser`，而是让手臂抬起来——`the arm is held slightly away from the body so the cuff is silhouetted against the backdrop`。

<!-- rule: refs-two-pass-edit -->
**改文字/换招牌/加道具走两趟，不要塞进一个 prompt。**

一个 prompt 里放两个改动（换装 + 改招牌、加道具 + 换背景），模型会在其中一个上妥协——通常保住一个、另一个比例走形或位置偏移。拆成两次单独提交：

```text
第 1 趟：Remove the price sign and easel from the scene
        → 出干净底图，确认被删干净
第 2 趟：Add the exact price sign and easel from <image2> to the right side of the shelf
        → 用参考图加回去，位置与比例才对
```

**为什么不能一步做完**：改文字尤其明显——只改文字会让元素的字形、尺寸、相对位置一起变形；先删后加能把「形状」交给参考图、把「位置」交给文字。

**什么时候用**：换招牌/改文字、加一个具体道具、换背景同时保留主体。**什么时候不用**：单一改动（只换装、只换背景）走一趟更快，多趟反而累积漂移。

第二趟若仍不稳，回到需求本身：这格是不是应该拆成两格（见 `qwen-image-comic` 的分镜表）。

### 判断清单

出图前对每个进入 `source_image_ids` 的图过一遍：

| 情况 | 处理 |
|---|---|
| 截图带 UI / 水印 | **裁到只剩主体**，压到约 1MP |
| 全身图被当 face 用 | 裁到脸部；或在 prompt 里只声明身份、不声称比例 |
| 穿搭图但脸被遮挡 | 裁到服装区域，prompt 写 `use only its clothing` |
| 参考图超过 ~1MP | `max_side=1024` 压一次 |
| 裁不掉的干扰 | 正面替代或改构图，不写排除句 |

`qwen_image_cast(action="resolve")` 只返回 `kind`、`width`×`height`、`tags`，**不会告诉你画面里有什么**——尺寸和用途标签替代不了读图。

**怎么读图：调 `qwen_image_inspect`，不要自己拼 mkdir/cp。**

```js
qwen_image_inspect(id="<资源ID 或 任务ID>")   // 或 path="/本机/图片/路径.png"
// → { copy: "/可读/副本.png", source, bytes, width, height, note }
// 然后对 copy 调用 read_image
```

它把「定位 → 复制到可读位置 → 返回尺寸」一次做完，工作区不可写时自动退到系统临时目录。

**为什么需要这一步**：`read_image` 只放行「当前工作区」与「临时目录」。直读图库路径会返回形如 `xx is a private Bot, and other Bots cannot reach its files` 的报错——那不是图坏了，也不是你没有视觉能力，**是沙箱拦了越界路径**。

**看到这个报错时直接调 `qwen_image_inspect` 重试，不要下结论说“我看不了图”，也不要手工设计复制流程。** 工具也报错时（例如 ID 不存在），按它给出的提示处理，再如实告知用户。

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

## 搜索参考图 → 导入 → 图生图

用户明确要求“上网找参考并生成”时，连续完成以下步骤，无需手动打开图库：

1. 使用当前会话可用的联网搜索/浏览器工具找图，查看原始来源与图片内容，取得 PNG/JPEG/WebP 的公开图片直链。插件负责导入，不自带搜索引擎；不要把搜索结果网页、预览页面或凭空编造的网址当图片。没有搜索工具时如实说明，可继续使用用户给的真实图片链接、文件或附件。
2. 调用 `qwen_image_import(url=真实图片直链, kind="source", name=简短名称)`。已有本机文件则传 path；用户上传的会话图片传完整 attachment（attachmentId、mediaType、bytes、width、height，可含 name）。只复制上下文实际提供的字段，不虚构。已有图库/资源 ID 无需重复导入。
3. 检查成功返回的 id、尺寸与 settings。用户要换画风、改颜色、按图中主体做编辑时，先查询资源工具，确认当前后端的 reference_edit.supported 为 true，调用 `qwen_generate_image(source_image_id=id, reference_mode="edit", scheduler="linear", prompt=明确的编辑要求)`；尺寸为32的倍数，不传 change_strength、控制图或蒙版；采样从纯噪声开始，步数沿用默认（本机 Turbo 为 8 步）。本机组件缺失或旧网关不支持时明确说明，不能自行切换或冒充原生编辑。用户只要保留照片做轻微变体，或明确指定变化幅度时，沿用 variation 默认模式和 change_strength（默认0.45）。
4. 继续通过插件显示真实进度、结果附件和图库记录。适当注明参考来源网页；导入失败只换可用直链或说明错误，不偷偷跑下载器/生图脚本。用户仅要求找图或导入时停在对应步骤，不额外生成。

公网 URL 不支持登录、Cookie 或内网/Tailscale 服务，重定向也会逐跳检查。图片限制与面板一致：PNG/JPEG/WebP、64MiB、最长边8192、3200万像素。HTML 页面需先浏览取得真实图片链接。导入时不启动模型或 SSH，也不改变本机/远程模式。

导入用途不会加工图片：control 必须本身就是线稿/姿态/边缘等有效结构图；mask 必须是用户需要的黑白蒙版，不会把普通照片自动变成姿态或蒙版。需要生成这些素材而工具未提供相应能力时明确说明。

