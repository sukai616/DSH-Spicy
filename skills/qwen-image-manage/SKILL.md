---
name: qwen-image-manage
description: Qwen 图像管理手册：预设保存与加载、LoRA/蒙版等资源选择、远程同步与进度、批量提交与队列、图库检索、客观评分。先加载 qwen-image，遇到这些低频操作时再加载本技能。
whenToUse: 用户要保存或加载预设、挑 LoRA 与蒙版、跑批量、查队列、检索图库、评分，或要看远程同步与卸载进度时，在 qwen-image 之后加载。普通出图不需要。
---

# 预设、资源、批量与评分（qwen-image 的补充）

> 工具调用与参数真值以 `qwen-image` 为准；读图见 `qwen-image-refs`；分组见 `qwen-image-cast`。本文只写低频管理操作，出图判断不在这里。

## 配置与保存高级参数（不等于生成）

**参数只能来自插件里真实存在的选项**，不许编造：

1. 先 `qwen_image_resources` 查真实 LoRA、资源 ID 与 `reference_edit.supported`；查不到的 LoRA 名字不许写进 `lora_paths`。每个 LoRA 的 `meta` 是它旁边同名 `.json` 说明文件（用途、触发词、推荐权重、验证过的模式、互斥/冲突），`documented=false` 表示没有说明，只能按文件名推断用途，推荐时要告诉用户。
2. 组合按「按意图选工作流」表照抄；表里没有的意图按「要不要锁身份」二分，不自创组合。
3. 比例与尺寸从官方七档里选，本机 Turbo 的步数、guidance、负向词按「参数真值表」。
4. 用户直接给了参考图 / LoRA / 蒙版文件：**先导入再选**（图片 `qwen_image_import(kind=source/control/mask)`；LoRA 用 `kind="lora"` 导入本机 `.safetensors` 或模型站文件 `url`，≤2GB，只收 Qwen-Image-2.1 的），拿到真实 ID/路径后再传参数。
5. 缺资源（LoRA 不在库里、后端不支持某模式）就明说缺什么，让用户提供或换方案，不要用别的参数凑一个看起来能跑的组合。

| 要做的事 | 工具与操作 |
| --- | --- |
| 查 LoRA、已导入图、蒙版 | `qwen_image_resources(kind, query)`，不加载模型；`lora_combos` 是面板「纪实真实 / 商业锐利 / 干净美颜」解析到真实路径后的组合 |
| 推荐 LoRA/高级设置并等用户确认 | `qwen_image_plan(action="propose")`，用户确认后 `qwen_generate_image(plan_id)`；规则见 `qwen-image` 的「方案与确认」 |
| 按面板当前设置出图 / 把方案送进面板 | `qwen_image_plan(action="from_panel")` / `qwen_image_plan(action="to_panel", plan_id)` |
| 看/取出预设 | `qwen_image_presets` 的 `list` 取 id 与 revision；`load` 检查 issues，取 settings 与用户要求合并 |
| 保存预设 | 先 list，再 `save`（`from_job_id` 存完成图配置，或 `settings` 存新组合），都带 revision；覆盖已有预设要同时传真实 id，用户没要求覆盖就新建 |
| 重命名 / 默认 / 删除 / 备份 | `rename` / `set_default` / `clear_default` / `delete` / `export` / `import`，仅执行用户要求的操作，写操作带 revision |
| 查运行位置、卸载时间 | `qwen_image_connection(action="status")`，不建立 SSH |
| 切换本机/远程、改空闲时间 | 必须由用户要求；先 status 取 revision，再 `switch` 或 `set_idle`，立即生效不需重启 |

切换后端不能当作失败重试的手段；上传、排队或生成中工具会拒绝切换，等任务结束。不要声称 connectionMode 只能手动改或必须重启，以工具返回为准；工具尚未注册时才说明需要重新加载，不能用 shell 改配置。

**保存 settings 是整套替换，不是补丁**：省略的字段回到内置默认值，所以修改已有预设要先 load、合并、再整套保存。settings 与生成工具参数名相同但不含 prompt，不要塞连接密钥或 Python/模型/缓存目录。**加载预设不会自动出图，也不会替换面板里正在编辑的草稿**：要按预设出图，先 load、确认 issues 为空，再把 settings 与完整 prompt 交给生成工具。

### 资源选择与高级参数

参数的完整语义以工具 schema 为准，这里只写**判断规则**：

- 先查资源再选：LoRA 用返回的 `path`，图片用返回的 32 位 `id`；不猜路径、图片 ID、ControlNet 权重或 LoRA 兼容性。文件名不能证明一张图是有效蒙版，不清楚用途就问用户。
- `lora_paths` 与 `lora_scales` 一一对应，最多 8 个；面板默认权重 0.8，工具省略时是 1.0，保存预设时显式写出权重。
- **选模式的判断规则在 `qwen-image`「继续调整」**（variation / edit / 局部重绘 / 结构控制各自的条件与互斥关系），本技能不重复，避免两处漂移。
- 本机 Turbo 不传负向词、guidance 只能是 1：要避免某个元素就写成正面描述（把“不要太紧”写成“宽松、面料不贴腿”）。远程质量档才有负向词；只传负向词会被抬到 guidance 2.5。
- `text_encoder` 默认 `full`；`small` 只在“快速试稿 + 英文 + 画面无文字数字 + 非 edit/控制”时用，换档会重载模型，同一批任务保持同一档。
- linear 是默认；控制/蒙版/edit 只能用 linear，另外两个调度器仅用于支持的普通文生图。先看 `remote_capabilities`：配套 Qwen 网关支持 LoRA、ControlNet、蒙版、变体和三个调度器，普通 OpenAI Images API 只有基础文生图。不得静默丢弃高级预设参数。
- seed 不指定即随机，固定 seed 便于比较；保存完成图会保留其实际种子，要随机种子预设就用 `settings` 保存并省略 seed。
- load 返回 issues 时不提供可提交 settings，先重选或移除缺失项；冲突时重新 list，不用旧 revision 循环重试；不要删图库或移动资源来“修”预设错误。

### 远程使用与进度

- 资源和预设引用客户端电脑上的真实 path / 图片 id；插件按 SHA256 自动同步选中的文件到远程私有缓存，不需要猜服务器路径（`lora_paths` 是本机输入，网络上只传内容哈希与 scale）。首次同步大 LoRA 可能较慢，资源被移动或删除要在资源库重选。
- 按需 SSH 只在真正提交生图时连接；资源/预设/配置查询不会唤醒连接。离线返回的 `remote_capabilities.verification="on_generation"` 只是“已配置协议的预期能力”，不是服务器在线证明。最后一个任务结束后按设置计时，确认卸载才断开。
- 上传、排队、加载、真实采样步数和保存结果会同步到会话卡片、创作页和图库；切换页面不会取消任务。不要把上传或模型加载说成采样进度，也不要编造百分比。
- 服务器返回的图先保存回客户端图库再显示附件；隐私分类只影响图库，绝不隐藏对话图片。
- 本机与 CUDA 的量化和随机数不同，同一 seed 不保证像素一致；固定同一后端、精度、分辨率、步数、调度器、提示词和 LoRA/控制参数后，seed 才有复现意义。


## 客观评分：qwen_image_score

`qwen_image_score({ids, write?})` 对已完成任务算本地指标：edge/detail、grain、饱和度、亮度、肤色占比、高光/阴影剪切，并给暂定 flags（heavy-grain / texture-overload）。它是**诊断报告，不是 pass/fail 门禁**；阈值要等人工 ground truth 校准。`write=true` 只在图片旁写 `qa.json`，不改图片、收藏或任务记录。评分不加载模型、不建 SSH。

命中 `heavy-grain` / `texture-overload` 时用 `qwen_image_reroll({ids})` 重投：同 prompt、同参数、seed+1，原图保留。它只重投命中标记的图，不重试未命中的；新图出来后再次评分。

## 批量、队列与检索

参数细节见各工具的描述，这里只写使用规则：

- **批量提交**：`qwen_image_batch({jobs:[...]})` 一次 1–100 个独立任务，返回真实 id、**不等待出图**；失败按 index 报告，不自动重试已接受任务。一次调用就能填满队列（容量也是 100），不要拆成多次。本机后端单 worker 物理串行，没有 `max_parallel`，不要试图并发；队列满由服务端拒绝。**需要逐张目视后修正下一张的连续序列不要整批提交**，改为逐张 `qwen_generate_image`。
- **批量导入/导出**：`qwen_image_import_many` 一次 1–20 个本机路径，同内容同 kind 返回已有 id（`deduped: true`）；`qwen_image_export` 复制 `<id>/image.png`、`job.json` 和 `manifest.json` 到指定目录，原图库不动、目标存在时拒绝覆盖。
- **查询与取消**：`qwen_image_jobs(ids?, status?, limit?)` 批量看状态或整条队列（只读）；`qwen_image_cancel(ids)` 取消排队/生成中的任务（不删图，远程任务只有当前 DSH 进程仍持有请求时才能取消）；单个结果的附件仍用 `qwen_image_status(id)`。
- **检索图库**：`qwen_image_gallery(...)` 按提示词、种子、收藏/归档、来源图或时间检索，只返回元数据与血缘字段，不返回图片或路径，也不改收藏。
- 工具遵循 DSH 权限；不自动公开图片、切换服务或改变调用模型的行为规则。图片由工具的附件卡片显示，**不要把宿主返回的本机附件路径手写成 Markdown 图片链接**（含空格的路径尤其会坏）。视觉质量依据实际返回的图判断，不声称看见尚未生成的图。切换 LoRA 组合时后端会重新加载模型，Agent 不手动卸载服务或改运行文件。本机原生编辑与文生图是不同模型实例，切换时卸载前一个；从纯噪声完整采样，不启用缓存跳步、提示词改写或自动重试；后端加载参考图时按 `QWEN_EDIT_RESOLUTION`（默认 1536）像素面积预算兜底预处理（若原图过大或带干扰，提交前仍按 `qwen-image-refs` 裁切并 `max_side=1024` 预压到约 1MP 再导入）。

## LoRA 说明文件

说明是 `.safetensors` 旁的同名 `.json`（三个 LoRA 目录都读），格式见 [docs/LORA-METADATA.md](../../docs/LORA-METADATA.md)。补说明用 `qwen_image_plan(action="lora_notes")`，只写用户告诉你的或模型卡写明的内容，没把握的字段留空，不要凭文件名编用途或权重。说明只影响推荐和方案警告，不会自动替用户选 LoRA。

## 多图参考的本机存储

`source_image_ids[0]` 存为 `reference.png`，其余为 `reference_1.png`…`reference_N.png`，加载时全部作为 `image_paths` 传给 `QwenImage21Edit`，不会偷偷退化成单图。创作页与预设已支持多图：第一张是主图，其余作为附加参考；导出预设会清空本机 ID，导入时按资源指纹重挂。
