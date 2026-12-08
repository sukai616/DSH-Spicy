# 工具分工与边界

共注册 17 个工具（含固定角色分组 `qwen_image_cast` 与生图方案 `qwen_image_plan`），按「方案 / 提交 / 查询 / 资源 / 图库 / 质量 / 连接 / 分组」分组。
先读这张表，再决定调用哪个，避免重复提交或把只读工具当提交工具。

## 方案与确认

| 工具 | 何时用 | 边界 |
|---|---|---|
| `qwen_image_plan` | `resources` 看每个 LoRA 的说明、内置组合和运行环境（本机/远程、原生编辑、尺寸档、耗时、限制）；`lora_notes` 把查到的 LoRA 用途写回说明；`propose` 给 1–3 套完整方案（LoRA、结构控制、局部重绘、尺寸、采样）；`from_panel` 读面板当前设置；`to_panel` 把方案送进高级设置让用户调整 | 只读不出图；`propose` 先按真实资源、LoRA 说明和后端能力检查，有错误整份退回；通过后显示方案卡片并**结束本轮**等用户选。Agent 不能自己确认方案，只有用户在卡片或面板点确认才算 |

插件设置「Agent 生图前确认」（`agentConfirm`）：`advanced`（默认）在显式用到 LoRA、结构控制、局部重绘或非默认采样时先弹 DSH 确认框，已在卡片/面板确认过的方案（24 小时内）直接放行；`always` 每次都确认；`off` 直接出图。面板自己点生成不受影响。

## 提交

| 工具 | 何时用 | 关键边界 |
|---|---|---|
| `qwen_generate_image` | 单张、要立即拿到附件；`source_image_ids` 多图（2–8 张）本机和远程网关都支持；用户确认方案后只传 `plan_id`（多选项时加 `option`） | 本机 Turbo 不接受负向词/非 1 的 guidance，也不接受 `image_mode`；超时先查 status |
| `qwen_image_batch` | 1–100 个独立任务、先拿 ID | 异步，不等待出图；服务端单 worker 串行执行，队列容量 100，一次调用即可填满，不要拆分；需要逐张目视修正的序列不要整批提交 |
| `qwen_image_reroll` | 已完成图命中 QA 标记后重投 | 同参数 seed+1；原图保留；未命中不重试 |

## 查询

| 工具 | 何时用 | 与相邻工具的区别 |
|---|---|---|
| `qwen_image_status` | 单个 ID，要取回图片附件 | 返回附件；不要用它批量查 |
| `qwen_image_jobs` | 1–200 个 ID 的状态/队列/计数 | 只返回元数据，不返回附件 |
| `qwen_image_gallery` | 按提示词/种子/收藏/时间检索历史任务 | 只读；返回血缘字段；不是资源清单 |
| `qwen_image_cancel` | 取消排队/生成中的任务（一次最多 50 个） | 不删图；已结束任务逐条报告而非副作用 |

## 资源与预设

| 工具 | 何时用 | 边界 |
|---|---|---|
| `qwen_image_import` | URL / 本机文件 / 对话附件 → 资源 ID；`kind=lora` 导入本机 `.safetensors` 或 Hugging Face / Civitai / ModelScope 的文件地址（≤2GB），可带 `notes` 写说明 | 单个；不生成；网络下载 LoRA 先弹确认；旧版 Qwen-Image、Flux、SD 的 LoRA 直接拒绝 |
| `qwen_image_import_many` | 1–20 个本机文件批量导入 | 同内容同 kind 复用 ID |
| `qwen_image_resources` | 查 LoRA（含说明文件 `meta`）、内置 LoRA 组合、已导入图片、原生编辑能力 | 不是图库检索；不返回像素 |
| `qwen_image_inspect` | 把资源/任务/本机图片复制成可读副本，供 `read_image` 打开 | 只复制不改原图；不导入、不生成。`read_image` 报 private-Bot 访问错误时先用它，不要手工拼 `cp` |
| `qwen_image_presets` | 保存/加载/导入导出整套参数 | 只存参数与资源指纹，不存 prompt 正文 |

## 图库与交付

| 工具 | 何时用 | 边界 |
|---|---|---|
| `qwen_image_export` | 把完成任务复制给外部图库/工具 | 只复制；目标存在时拒绝覆盖 |
| `qwen_image_score` | 客观指标诊断（grain/edge/skin） | 不是 pass/fail 门禁；语义失败抓不到 |

## 分组（固定角色）

| 工具 | 何时用 | 边界 |
|---|---|---|
| `qwen_image_cast` | 查（list/show/resolve/check/where）与改（create/update/delete/add/remove）分组，把一个角色的脸、身材、穿搭、场景按 role 分桶 | 配合 `qwen_generate_image(cast=…)`；写操作需 list 返回的 revision，删除另需 `confirm: true`；删资源前先 `where` 反查引用 |

## 连接

| 工具 | 何时用 |
|---|---|
| `qwen_image_connection` | 实时切本机/远程、改统一空闲时间；不触发生成 |

## 常见组合

- 带高级设置的出图：`qwen_image_plan(resources)` → `qwen_image_plan(propose)` → 用户在卡片/面板确认 → `qwen_generate_image(plan_id)`
- 库里没有合适的 LoRA：网页搜索 Qwen-Image-2.1 LoRA → 读模型卡 → 作为方案选项提出 → 用户选中后 `qwen_image_import(kind=lora, url, notes)` → 重新 `propose` → 确认后生成

- 新场景/新姿势先探索：`qwen_generate_image` 文生图 → 选一张 → 再决定是否用参考图
- 一次性出多张对比：`qwen_image_batch` → `qwen_image_jobs` → `qwen_image_score`（本机串行，百张队列要几个小时，先估算耗时）
- 纹理翻车重抽：`qwen_image_score` → `qwen_image_reroll` → `qwen_image_jobs`
- 参考包入库：把本机参考图整理好 → `qwen_image_import_many` → 生成（`ref_pack` 是作者本机另一套整理工具，不在本插件内）
- 完成任务交付：`qwen_image_export` 复制到指定目录，再交给外部图库工具（作者本机的 finder 工具不在本插件内）

## 明确不做的事

- 不在 `qwen_image_jobs` 里返回图片附件（会把一次查询变成几十张图）。
- 不把 `qwen_image_score` 当自动门禁；语义质量要人工/VLM 标注。
- 不用 `qwen_image_batch` 等待出图；等待会占住会话，轮询 `jobs` 更稳。
