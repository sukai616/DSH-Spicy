---
name: qwen-image-refs
description: Qwen 图像读图与参考图手册：任何需要“看懂一张图”的场景（查看或确认素材、检查和对比生成结果、描述图里有什么）的沙箱读图做法，读图补提示词（逐个 role 写实际观察而非泛化描述、UI 截图裁切硬门禁、干扰分类处理与两趟编辑），以及搜索参考图并导入后做图生图/原生编辑。先加载 qwen-image，需要读图或用到参考图时再加载本技能。
whenToUse: 任何需要“看一张图”的时候都加载：用户给了参考图、附件或本机图片；要查看、确认或认可素材；要检查、对比、评价生成结果；要描述图里有什么；要核对角色或分镜是否一致；要按图改图、保脸、换装、换姿势、多图参考或固定角色出图；或要求上网找参考图并生成。在 qwen-image 之后加载。纯文生图且不需要看任何图时不需要。
---

# 参考图：读图、搜图、导入（qwen-image 的补充）

> 工具调用和本机 Turbo 参数真值以 `qwen-image` 为准；分组见 `qwen-image-cast`。本文只写**怎么读图、怎么把素材处理合规并送进工具**。

## 怎么把图「看到」（任何读图场景）

- **刚生成的图**：`qwen_generate_image` 返回的附件直接在对话里看，不需要复制。
- **其他所有图**（素材 `<localMfluxDirectory>/assets/images/<assetId>/image.png`、历史任务输出 `<localMfluxDirectory>/images/<任务ID>/image.png`、本机文件）：**直接调 `qwen_image_inspect` 拿可读副本再 `read_image`，不要自己拼 `mkdir`/`cp` 或先试直读**：

```js
qwen_image_inspect(id="<资源ID 或 任务ID>")   // 或 path="/本机/图片/路径.png"
// → { copy: "/可读/副本.png", source, bytes, width, height, note }
// 然后对 copy 调用 read_image
```

它把「定位 → 复制到工作区可读副本（不可写时退系统临时目录）→ 返回尺寸」一次做完，并自动带 ID 前缀避免多张 `image.png` 互相覆盖。

- **为什么必须走这一步**：**即使宿主策略是 `danger-full-access`，`read_image` 仍走另一套访问控制**，只放行「当前工作区」与「临时目录」。直读图库路径会报 `xx is a private Bot, and other Bots cannot reach its files`——那不是图坏了，也不是你没有视觉能力，直接调 `qwen_image_inspect` 重试。工具也报错时（例如 ID 不存在），按提示处理并如实告知用户。
- **“认可素材”是用户的动作**：把观察到的内容写出来请用户确认；不要因为素材“已在某个分组里”“以前用过”就自行宣布通过。
- `qwen_image_cast(action="resolve")` 只返回 `kind`、`width`×`height`、`tags`，**不会告诉你画面里有什么**——尺寸和标签替代不了读图。

## 参考图合规与 UI 裁切硬门禁（出图前必做）

<!-- rule: refs-crop-first -->
<!-- rule: refs-ui-screenshot-hard-gate -->
**先裁掉，再写 prompt——不要靠 prompt 排除干扰。** 外部实测与官方编辑文档指出两条结论：

1. **排除式措辞会把干扰拉回注意力**——点名等于强调（不要写「忽略界面」「no text」）。只说要用的，没说到的模型当环境。
2. **输入图过大会降质**——官方建议压到**约 1MP**，2048² 级别明显降低质量。（后端 `QWEN_EDIT_RESOLUTION` 默认 1536 仅作面积预算兜底，仍需在提交前裁净并预压到约 1MP。）

**UI 截图硬门禁（不是建议）**：带界面叠加层（状态栏、搜索框、按钮、点赞数字、底部图标栏、水印、字幕）的素材**不合规**，提交前必须裁掉；**不允许「先出一张看看」**——UI 的构图配色会被当参考，出来就是废图。不可裁（脸被挡、界面压五官）时停下来说明，不要自定「凑合能用」。

### 裁切与导入四步（裁到目标 → 压到约 1MP → 确认 → 重新导入）

1. **先看原图**：`qwen_image_inspect(id=ASSET_ID)` → `read_image`，判断目标区域（0–1 比例，左上角原点，无通用值）。
2. **裁掉干扰并预压到约 1MP**：同一调用里传 `crop` 与 `max_side=1024`：
   ```js
   qwen_image_inspect(id=ASSET_ID, crop={left:0.16, top:0.20, right:0.82, bottom:0.60}, max_side=1024)
   ```
3. **再次 `read_image` 确认**：核对主体没被切到、界面已裁净；不满意就调比例重来，原图不动。裁掉主体也算不合格。
4. **重新导入拿新 ID**：**裁剪副本没有资源 ID**，`.inspect-cache/` 的图 `cast` 与 `source_image_ids` 都用不了，必须 `qwen_image_import(path=副本, kind="source")` **拿新 ID** 再出图（分组场景见 `qwen-image-cast` 的「分组素材不合规怎么办」）。

裁干净之后，prompt **只列取用范围**：

```text
# 好：只列要用的
Image 2: use only for the face — bone structure, eyes, lips.
Image 3: use only for the garment — collar, sleeve length, fabric.

# 差：点名要忽略的（会把干扰拉回注意力）
Image 2: use the face. Ignore the UI, ignore the watermark, no text, no logos.
```

### 裁不掉的干扰：按类别处理

| 干扰类别 | 特征 | 处理策略（点名要用的 + 不提及其余） |
|---|---|---|
| **遮挡** | 有东西挡住要用的部位 | 只声明取未遮挡部分（`use only the <部位> from <imageN>`）；严重就换素材 |
| **背景污染** | 背景里有不要的人/物/环境 | 指定背景来源（`background from <imageN>`），或正面描述目标背景 |
| **主体附属** | 主体身上/手里/周围有不要的物件 | 只描述要保留的部分，其余不提；必要时改构图让干扰物理上无法入镜 |
| **叠加层** | UI、水印、字幕、贴纸 | **裁掉**（优先），裁不掉才正面描述底层表面（`a plain unmarked surface`） |

通用句式：`Image N: use only the <要用的部位/属性> — <可见特征>.`（`<…>` 换成实际观察）。

## 两趟编辑（先删后加）

<!-- rule: refs-two-pass-edit -->
**改文字/换招牌/加具体道具走两趟，不要塞进一个 prompt。** 单个 prompt 塞两个改动会让其中一个妥协或变形：

```text
第 1 趟：Remove the <element> from the scene → 出干净底图，确认删干净
第 2 趟：Add the exact <element> from <imageN> to <位置描述> → 形状交给参考图、位置交给文字
```

- **什么时候用**：换招牌/改文字、加具体道具、换背景同时保留主体。
- **什么时候不用**：单一改动一趟更快；**多格漫画角色序列与换脸严禁链式**（多趟会累积漂移，分别见 `qwen-image-comic` 与 `qwen-image-craft`）。第二趟仍不稳就考虑拆格。

## 读图补提示词（写实际观察，不写泛化套话）

**读图后必须写「这张图里实际是什么」，不能写「这类图通常是什么」**——prompt 文字会压过参考图，写「自然站姿」而图是坐姿就会出站姿，比不写更糟：

| role | 泛化错误（错） | 观察后如实写（对） |
|---|---|---|
| pose | 「自然站姿，双脚与肩同宽」 | 「坐在地上，双腿向右侧叠，左手撑地，右手放在膝上」 |
| face | 「标准正面五官，微笑」 | 「正面略侧，短发齐耳，单眼皮，薄唇，神情平静」 |
| body | 「匀称身材，比例协调」 | 「肩较窄、胯较宽，腿部占身高一半以上」 |
| outfit | 「休闲装」 | 「棕色鹿皮短夹克，罗纹下摆，袖口收紧，配蓝色直筒牛仔裤」 |
| scene | 「室内环境」 | 「靠窗的浅色墙客厅，左侧进光，地板有窗格投影」 |
| style | 「写实摄影」 | 「35mm 纪实，浅景深，肤色偏暖，轻微颗粒」 |

**无法观察时的正确处置**（不要用默认值填坑）：
1. **读图** → 写下实际关节/支撑面、衣物版型、脸朝向与光线。
2. **读不到**（损坏/非图片）→ 问用户，或用 `roles=[...]` 排除该成员。
3. **难描述** → 用具象描述转写，宁可啰嗦不抽象。
4. **只看到一部分**（被裁/遮挡）→ 只写看到的，缺的部分留给模型补，**不要编**。

## 搜索参考图 → 导入 → 图生图

用户明确要求“上网找参考并生成”时连续完成：

1. 用会话自带搜索/浏览工具取得 PNG/JPEG/WebP 公开图片直链；不把网页或编造网址当图片；无搜索工具时如实说明。
2. `qwen_image_import(url=真实图片直链, kind="source", name=简短名称)`（本机文件传 `path`，会话图片传完整 `attachment`；已有 ID 不必重复导入）。
3. 检查返回的 id/尺寸后，确认 `qwen_image_resources` 的 `reference_edit.supported` 为 true，再调 `qwen_generate_image(source_image_id=id, reference_mode="edit", scheduler="linear", prompt=明确编辑要求)`（32 倍数，不传 `change_strength`/控制图/蒙版，本机 Turbo 默认 8 步）；仅做轻微变体时用默认 `variation` + `change_strength`（默认 0.45）。
4. 适当注明来源网页；导入失败不偷偷跑下载器/生图脚本；仅要求找图或导入时停在对应步骤。

公网 URL 不支持登录/Cookie/内网（重定向逐跳校验）；限制与面板一致（PNG/JPEG/WebP、64MiB、最长边 8192、3200 万像素）；导入不启动模型或 SSH，也不加工图片（`control` 须本身是有效结构图，`mask` 须本身是黑白蒙版）。
