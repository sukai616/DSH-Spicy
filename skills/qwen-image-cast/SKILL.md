---
name: qwen-image-cast
description: Qwen 图像固定角色分组手册：qwen_image_cast 的 role 闭集与 tags、建组/加成员/出图、跨分组按角色拼、占位符、分组里该存什么、resolve 核对、体检与面板入口。先加载 qwen-image，用到分组时再加载本技能。
whenToUse: 用户说“用某某出图”“固定这个角色”“把这些图归成一组”“用 A 的脸 + B 的身材”，或要新建、修改、核对、删除分组时，在 qwen-image 之后加载。普通出图不需要。
---

# 固定角色分组（qwen-image 的补充）

> 工具调用和本机 Turbo 参数真值以 `qwen-image` 为准；读图规则见 `qwen-image-refs`。本文只写分组的用法与边界。

## 一个主体一套素材，组内按角色分桶

**分组 = 一个主体的全部素材**。同一个角色的 3 张脸、2 张身材、1 个场景放**同一个分组**，组内按角色（role）分小桶。之后说「用角色A出图」，就拿到该角色全部相关素材。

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
qwen_image_cast(action="create", label="角色A", aliases=["a"])
qwen_image_cast(action="add", name="角色A", role="face", asset_ids=[FACE1, FACE2, FACE3],
                tags=["特写"])
qwen_image_cast(action="add", name="角色A", role="body", asset_ids=[BODY1, BODY2], tags=["全身"])
qwen_image_cast(action="add", name="角色A", role="scene", asset_ids=[CAFE], tags=["咖啡店"])

# 出图：直接给名字
qwen_generate_image(cast="角色A", prompt="她靠窗坐着，右手扶着窗框。")
```

**图序固定** `pose → face → body → outfit → scene → style`。姿势必须在 `<image1>`（edit 模式硬要求），否则姿势退回默认站姿。

**每角色默认取 1 张**（`per_role` 可调，8 张总上限）。3 张脸不会都用上——同角色多张对一致性没帮助，只会挤掉其它角色。

**上限**：每个分组最多 **12 个成员**（写入时拒绝，读时 `check` 兜底）、每个成员最多 12 个标签、全库最多 200 个分组。

**筛选**：`roles=["face","body"]` 只取这些桶；`tags=["侧脸"]` 只取带该标签的成员；`extra="场景组"` 把另一个分组的成员并进来。

**跨分组按角色拼**：分组引用支持 `分组名:role1|role2` 后缀，让这个分组只贡献指定角色。这是「A 的脸 + B 的身材 + B 的姿势」唯一的正确写法——直接 `cast=A extra=B` 会让 A 先占满每个角色，B 的图被跳过：

```text
qwen_generate_image(cast="角色B:face", extra="角色A:body|pose", prompt="……")
# → <image1>=pose(角色A) <image2>=face(角色B) <image3>=body(角色A)
```

role 拼错会直接报错，不会静默退化成「不限定」。

**写 prompt 用 `{{face}}` / `{{body}}` 占位符**，会替换成真实 `<imageN>`。组合一变编号就位移，写死必然错位且不报错。

**逐角色改句式**：`qwen_image_cast(action="update", prompt={face: "Keep her exact face from {{face}}, no drift."})`，留空则用默认句式。

**分组里该存什么、不该存什么**：`prompt` 只存**跨素材稳定**的话术——身份锁定的强度措辞、这个主体永久禁用的写法（`banned`）。**不要把具体的身形/衣着/姿势描述写进分组模板**：

- 身形描述高度依赖当前用的 body 图。写死 `legs take up half her height` 后换一张 body 图就自相矛盾。
- 衣着描述必须来自**当前**的 outfit 图。写死就会与图打架，模型只能二选一。
- 姿势必须来自**当前**的 pose 图，且要与骨架实际姿势一致（见 `qwen-image` 的「姿势硬规则」）。

正确分工：分组负责「取哪几张图 + 用什么句式框住它们」，**具体内容由 agent 每次读图后现写进 `prompt` 参数**。默认句式（`ROLE_TEMPLATE`）已经提供了「copy proportions literally」「Background per <imageN>」这类**指向性**约束，足够框住模型；补内容是你的活。

**先看一眼再生成**：`qwen_image_cast(action="resolve")` 会为每张图返回 `kind`、`width`×`height` 和 `tags`。`role` 与 `kind` 是**多对多**关系（一张 `source` 全身照既可以是 body 也可以是 outfit，真人姿势照也能当 pose），所以写入时不做硬校验。但**这些只是元数据线索**，role 适配看实际画面不看尺寸（见 `qwen-image` 的「读图补提示词」），必须先用 `qwen_image_inspect` + `read_image` 逐张看图核对：
- `role=pose` 最好是 `control`（线稿/骨架）
- `role=face` 看画面里脸是否清晰占主且无遮挡/无 UI（不要只凭宽高尺寸就武断报「必须补特写」；若整图里脸太小或带界面，按下方流程先裁后导）
- `control` 图用在 `face`/`body`/`outfit` 通常不合适，`mask` 图不该出现在任何 role

**体检**：**不强制角色齐全**——只放脸、只放身材、只放姿势或只放场景都是合法分组，需要时用 `roles=...` 再组合另一个分组补足。`check` 只报真正的问题：成员资源已删除、超张数上限、`pose` 角色放了非骨架图。

## 分组素材不合规怎么办

<!-- rule: cast-does-not-bypass-refs -->
**`cast` 只负责「取哪几张图 + 用什么句式」，不豁免 `qwen-image-refs` 的素材合规要求。** 分组里躺着带界面叠加层（状态栏、搜索框、按钮、点赞数字、底部图标栏）的截图，不因为它在分组里就变成合规素材——**分组不能给素材做背书**。

`check` 与 `resolve` 都**只看元数据**（`kind`、尺寸、tags），不判断画面内容，所以「一张带 UI 的截图当 face」能一路静默通过。合规判断只能靠你自己 `qwen_image_inspect` + `read_image` 看图。

判定顺序（必须按这个顺序，不要反过来）：

1. 先 `resolve` 拿图序，再**用 `qwen_image_inspect` + `read_image` 逐张看实际画面**。别跳。
2. 发现不合规成员 → **暂停出图**，按 `qwen-image-refs` 的「参考图合规与 UI 裁切硬门禁」处理：`qwen_image_inspect` 裁剪 → `read_image` 确认 → `qwen_image_import(path=副本)` 拿**新资源 ID**。
3. 用新 ID 出图。此时**不能用 `cast=`**（新 ID 不在分组里），改为手拼：

```text
# 合规成员沿用分组里的 ID，不合规成员换成裁剪后导入的新 ID
qwen_generate_image(
  reference_mode="edit", scheduler="linear",
  source_image_ids=[POSE_ID, NEW_CROPPED_FACE_ID, BODY_ID],
  prompt="<逐张写实际观察 + 具体姿势文字>"
)
```

**图序规则不变**：有姿势图时姿势图仍在第一位（`edit` 硬要求，见 `qwen-image` 的「姿势硬规则」），脸图第二，身材图第三。手拼时 `prompt` 里的 `<imageN>` 必须自己数对，别沿用分组模板的编号。

**这不是「不能用 cast」**——是「成员不合规时 cast 不够用」。合规模材料照常用 `cast=` 最省事；只要有一个成员被换过，就必须改成手拼。想让分组长期可用，就在裁剪后把新 ID 补进分组（`action="add"`），并把旧的不合规成员移除。

**选 face 成员的硬要求**：脸必须占画面主要部分、且没有界面压在五官上。全身照、带 UI 的截图、脸被手或手机遮住的自拍照，都不能直接当 `face`——先按上面的流程裁，或请用户补一张特写。

**同一张脸可以出现在多个分组里**：同一个角色配不同身材、不同场景做多套造型是正常用法（如「角色A-瘦」「角色A-丰满」共用同一张脸图，各配不同 body），不报警也不做「是否同一人」的内容判断。`where asset_id=<id>` 反查引用，**删资源前先查**。

**面板**：
- 资源库 → 顶部「分组」：新建/编辑分组，按角色分小桶显示，可给成员打标签
- 资源库 → 导入图片后：弹窗询问「加入哪个分组 / 什么角色」，也能直接新建分组；点「跳过」图片照常留在资源库
- 创作页 → 顶部「从分组开始」：选一个分组直接出图，参考图与提示词段自动展开（手选图会被清空）

三视图锁身份（正/侧/背三张同角色图）的起步配置见 `qwen-image-craft`。

