# 图像工坊全链路审视（2026-12-03）

> **时点说明**：这是 2026-12-03 当天的审视快照，行数、版本和“仍然开放”清单都会过期（例如 server.py 的默认尺寸已改为 896×1216，P3-2 已不成立）。需要现状请读代码和 `skills/`，不要把本文当现行规范。

## 一、链路总览

```
用户自然语言
   │
   ▼
[L0] Agent 决策层 ─────────────────────────────────────────────
   │  · 工具 description（tools.ts / workspace-tools.ts / cast-tool.ts / batch-tool.ts）
   │  · 参数 schema（generation-parameters.ts，逐字段 required/type/range）
   │  · 技能注入（skills/qwen-image、studio-creation、studio-model-setup）
   │  · 工作流正本（docs/recipes/workflow-routing-v1.md）
   ▼
[L1] 插件 UI（React，client.js） ───────────────────────────────
   │  studio.tsx          创作页：草稿、提交、1.5s 轮询、图库视图
   │  advanced-settings   高级参数（LoRA/ControlNet/蒙版/尺寸）
   │  resource-manager    资源库：导入、删除、分组入口
   │  cast-manager        分组弹窗：role 分桶、tags
   │  preset-bar          预设存取
   │  api.ts              fetch 封装（5s GET / 15s POST / 240s cast+presets）
   ▼
[L2] 插件宿主（Node ESM，index.js） ───────────────────────────
   │  tools.ts            qwen_generate_image 注册 + withCast 展开
   │  workspace-tools.ts  import/resources/presets 工具
   │  cast-tool.ts        qwen_image_cast 9 个动作
   │  batch-tool.ts       批量提交（同一 expandCastArgs）
   │  generation-request  validateGeneration + generationPayload（19 字段白名单）
   │  worker.ts           本地/远程切换、spawn Python、健康检查
   │  storage.ts          job 原子读写、图库索引
   │  assets.ts           资源导入/删除（托管副本）
   │  presets.ts          预设 CRUD + revision 锁
   │  remote*.ts          远程队列、SSH 隧道、能力探测
   ▼
[L3] 本地 Python 服务（backend/server.py，127.0.0.1:19388）─────
   │  validate()          参数二次校验（与 TS 层重复但有模型侧约束）
   │  JobQueue            ThreadPoolExecutor(max_workers=1) + MAX_QUEUE=100
   │  输入落盘            reference.png / reference_N.png / control.png / mask.png
   │  load_engine()       按 variant 选 QwenImage21 / Edit / Controlnet
   │  generate()          mflux generate_image → PNG
   │  环境变量            QWEN_MODEL_PATH / FAMILY / QUANTIZE / SMALL_TEXT_ENCODER
   │                      / EDIT_STRENGTH / EDIT_RESOLUTION
   ▼
[L4] 模型层（mflux + MLX）
   │  Qwen-Image-2.1-Turbo（8 步、cfg1、8bit）
   │  变体：txt2img / edit(多图) / controlnet(union)
   ▼
[L5] 可选远程后端
      Qwen 网关 /v1 或 ComfyUI（同一 worker 接口，能力经 remote_capabilities 探测）
```

### 数据流关键节点

1. **Agent 路径**：工具调用 → `withCast`（若带 cast）→ `validateGeneration` → `generationPayload` → `worker.post("/v1/jobs")`
2. **面板路径**：draft → `generationPayload` → `dispatch` → 同一个 `/v1/jobs`
3. **共同后端**：`server.validate` → 输入快照落盘 → 入队（202 即回执）→ 单 worker 串行 → 引擎加载/复用 → 生成 → `job.json` 状态更新
4. **回传**：前端 1.5s 轮询 `/state`（增量）→ 图库 → 对话附件

---

## 二、skills / 工作流 / 文档的分工

| 载体 | 读者 | 触发时机 | 承担职责 | 不该承担 |
|---|---|---|---|---|
| **工具 description** | Agent | 每次会话看到工具列表时 | 选型、参数语义、硬性禁止（如 cast 不能和 source_image_ids 同用） | 长流程、模型实测数据 |
| **参数 schema** | Agent + 宿主校验 | 调用瞬间 | 名称、类型、范围、required | 业务规则 |
| **`skills/qwen-image/SKILL.md`**（497 行） | Agent | 生图类请求命中技能 | 意图分流表、模型参数真值、失败模式、LoRA 组合 | 安装部署 |
| **`skills/studio-creation/SKILL.md`**（22 行） | Agent | 用户问"该用哪条流程" | 路线选择入口 | 具体参数 |
| **`skills/studio-model-setup/SKILL.md`**（30 行） | Agent | 安装/部署/排错 | 环境准备与验收 | 日常出图 |
| **`docs/recipes/workflow-routing-v1.md`**（356 行） | Agent | SKILL 指引"查命令骨架"时 | 可复制的配方、实测数据、失败模式全表 | 选型入口 |
| **`AGENTS.md`**（108 行） | 安装者 Agent | 安装、升级、维护 | 部署顺序、备份、回滚、发布 | 生图参数 |
| **`README.md`** | 人类/市场 | 了解与安装 | 卖点、安装入口 | 技术细节 |
| **`docs/SETUP.md` / `REMOTE.md` / `WINDOWS-LOCAL.md`** | 人类/Agent | 环境搭建 | 分平台步骤 | 创作流程 |

**设计意图**：L0 决定"调什么"，SKILL 决定"怎么想"，workflow 决定"抄什么命令"，AGENTS 决定"怎么装"。

---

## 三、发现的问题

### P0-1 数据丢失：UI 保存分组会清空提示词模板（已修）

**现象**：在面板里编辑任意分组并保存，该分组的 `prompt.face` / `prompt.body` / `prompt.scene` 全部消失。

**根因**：
- 前端 `cast-manager.tsx` 只提交 `prompt: { banned: [...] }`
- 后端 `prompt: args.prompt ?? current.prompt` 是**整对象替换**
- `{}` 是 truthy，所以 `current.prompt` 永远被覆盖

**实证**：审计时 `cast.json` 两个分组的 prompt 都只剩 `{"banned":[]}`。

**修复**：新增 `mergePrompt(current, incoming)` 深合并——只覆盖显式给出的 role 键，传空串则删除该键（回落到默认句式）。`cast-tool.update` 与 `index.ts` 的 `save` 都改用它。

---

### P0-2 静默失败：没有 cast 时 cast 专属参数被丢弃（已修）

**现象**：`qwen_generate_image(roles=["face"], per_role=2, prompt="...")`（忘了 cast）不会报错，但 `roles` / `per_role` 不在 `generationPayload` 白名单里，被静默丢弃，出图结果与预期完全不同。

**根因**：`withCast` 在无 cast 时直接 `return { args }`，不检查孤儿参数。

**修复**：`cast-expand.ts` 增加入口校验——无 cast 却传了 `pose`/`extra`/`roles`/`tags`/`per_role` 时直接报错并说明补 cast。

> 这是本项目反复出现的失败模式：schema 加了参数、白名单没加 → 静默丢弃（`text_encoder` 曾这样失效过一轮）。本次在 cast 参数上又出现一次。

---

### P1-1 数据一致性：删资源不检查分组引用（已修）

**现象**：删除被分组引用的图，分组留下死引用，直到下次出图才报"资源已失效"。

**修复**：`/resources` 的 delete 分支先 `groupsUsing(book, id)`，被引用则拒绝并列出「哪个分组、哪个 role」在用。

---

### P1-2 文档与实现不符：参考图预处理分辨率

- 文档：`SKILL.md:489`「参考输入按 **1024** 像素面积预算预处理」
- 代码：`server.py:422` `output_resolution=int(os.environ.get('QWEN_EDIT_RESOLUTION', '1536'))`

**修复**：文档改为 `QWEN_EDIT_RESOLUTION`（默认 1536）。

---

### P1-3 edit 是否强制 full（二次判定：以实测为准，强制）

- 文档（两处）与 `tests/test_worker.py::test_edit_forces_full` 都要求 edit 强制 full
- 代码 `text_encoder_mode()` 在某次改动中去掉了强制，注释称「small 自带视觉塔，不再写死」
- **用户判定：edit 强制 full 是实测结论**

**修复（方向纠正）**：不是改文档迁就代码，而是恢复 `text_encoder_mode()` 对 `reference_mode=edit` 与结构控制强制返回 `full`。这是「代码偏离实测结论」，文档和测试原本是对的。

---

### P2-1 产品闭环缺口：面板不支持分组

**现象**：分组只能在「资源库」里建，出图必须回对话用 `cast=`。面板的 `creation-draft.ts` 完全没有 cast 字段。

**影响**：用户在面板里精心建好的分组，在面板点「生成」时用不上；必须切回对话。这正是"管理入口在 A、使用入口在 B"的割裂。

**建议**：草稿增加 `castId`，创作页顶部加「从分组开始」下拉；提交时后端展开。或者明确产品定位为"分组只服务 Agent"。

---

### P2-2 UI 无法编辑 role 提示词模板

**现象**：弹窗里只有「禁用写法」输入框，没有 face/body/scene 模板编辑。模板只能靠 Agent 调 `qwen_image_cast(action="update", prompt={...})`。

**影响**：普通用户无法调整提示词策略；而模板恰恰是这套分组最有价值的部分（身形四层锚点等）。

**建议**：弹窗加「提示词模板」折叠区，6 个 role 各一个 textarea，留空即用默认。

---

### P2-3 文档重复与漂移（结构性）

| 主题 | 出现位置 |
|---|---|
| `mva@0.6` LoRA 组合 | SKILL.md、workflow-routing |
| `768×1376` 连戏尺寸 | SKILL.md、workflow-routing |
| guidance / 步数 / 32 倍数 | SKILL.md、workflow-routing、AGENTS 部分 |
| 偷窥序列规则 | SKILL.md、workflow-routing |

两份文档共 853 行，重叠主题至少 6 处。**已经发生过漂移**（P1-2、P1-3 就是典型）。

**建议**：确立单一真相源——SKILL.md 只保留「判断规则 + 指向」，workflow-routing 保留「命令骨架 + 实测数据」；重复的结论改为链接引用。

---

### P2-4 分组数据校验（按用户决定调整方案）

**不采用 kind↔role 硬校验**：`kind` 是导入用途（source/control/mask），`role` 是语义角色，两者是多对多——一张 `source` 全身照既可以是 body 也可以是 outfit，真人姿势照也能当 pose。硬映射会误伤合法用法。

**改为把判断依据交给 Agent**（已实施）：
- `Resource` 与 `resolve` 输出新增 `kind` / `width` / `height`，每个成员都能看到"这是什么用途的图、多大"
- `check` 对反直觉组合给 warning（pose 不是 control、control 用在非 pose、mask 出现在任何 role），措辞说明"按实际画面确认"，不阻断
- `SKILL.md` / `workflow-routing` 增加核对约定：face 要挑脸占比大的图，全身照当 face 锁不住身份

仍待处理：
| 缺口 | 影响 |
|---|---|
| `update members` 只校验格式不校验存在性 | 可写入不存在的 assetId，留下死引用 |
| `delete` 工具（Agent 侧）无 confirm | Agent 一次误调用即删分组 |

---

### P2-5 分组 API 无法改单个成员

**现象**：`qwen_image_cast` 只能 `add` / `remove` / 整组 `members` 替换。改某个成员的角色必须「读出全部 → 改一项 → 整体写回」，容易丢数据。

**建议**：增加 `update` 动作用于单个成员（`asset_id` + `role` / `tags`）。

---

### P3-1 分组 id 对中文不可读

`slug("抖音a")` → `g0f5otg`。唯一但不可读，`where` / 日志里的 id 没有辨识度。

**建议**：允许用户自定义 id（如 `douyin-a`），或展示时始终带 label。

---

### P3-2 双层默认值不一致

- `generation-request.ts`：默认 896×1216（已与文档对齐）
- `server.py:validate`：默认 1024×1024

插件路径总会传值，所以不影响；但**直接调 `/v1/jobs`（远程网关、脚本、旧客户端）**会拿到 1024×1024，与文档不符。

**建议**：server 默认改为 896×1216，或显式要求必传。

---

### P3-3 轮询与性能

- `/state` 固定 1.5s 轮询，即使无任务
- `loadCastCatalog` 每次调用都全量 `listResources`（扫资源 + 所有 job）

实测 `loadCastCatalog` 17ms、资源 57 个，当前规模无问题；但如果图库涨到数千张，`/cast` 的 GET 会变慢，且 5s 超时会先触发。

**建议**：cast 的 GET 不调用 `listResources`（分组本身不需要资源元数据，只有 check/resolve 需要）。

---

## 四、已修复清单

| 编号 | 问题 | 改动 |
|---|---|---|
| P0-1 | UI 保存清空提示词模板 | `cast.ts` 新增 `mergePrompt`；`cast-tool.ts`、`index.ts` 改用 |
| P0-2 | 孤儿 cast 参数静默丢弃 | `cast-expand.ts` 入口校验 |
| P1-1 | 删资源不查分组引用 | `index.ts` delete 前 `groupsUsing` |
| P1-2 | 1024 vs 1536 | `SKILL.md` 改文档 |
| P1-3 | edit 强制 full 说法 | `SKILL.md`、`workflow-routing` 改文档 |

**新增测试 3 项**：`mergePrompt` 保留模板、空串复位、非对象输入不清空。全量 **147 passed / 1 skipped**。

---

## 五、第二轮修复（P2-4 → P2-1 → P2-2 → P2-3）

| 编号 | 内容 | 结果 |
|---|---|---|
| P2-4a | `update members` 写入前校验 assetId 是否存在 | 已修 |
| P2-4b | Agent 侧 `delete` 要求 `confirm: true` | 已修 |
| P2-1 | 面板支持分组：草稿加 `castId`/`castLabel`，创作页顶部「从分组开始」下拉，`/jobs` 路由用同一个 `withCast` 展开 | 已修 |
| P2-2 | 弹窗加「提示词模板（高级）」折叠区，6 个 role 各一个 textarea，配合 `mergePrompt` 不再丢数据 | 已修 |
| P2-3 | 文档去重：SKILL 为判断正本、workflow 为操作正本；删除 workflow 重复的配方速查表；两处顶部加职责边界声明 | 已修 |

**P2-1 的两个关键约束**（已用测试锁定）：
- 分组模式下不允许再手选参考图/控制图/蒙版（两套来源打架）
- 分组模式仍允许显式覆盖 LoRA 与尺寸（用户显式选择优先于分组默认）

**P2-3 的漂移治理**：删除重复表比"两边同步"可靠——少一份就少一个漂移源。剩余仍重复的内容（全局前提表、偷窥/连戏规则、身形锚点）已在表头标注「参数真值以 SKILL 为准，本表为速查副本」。

## 六、第三轮（用户追加）

| 项 | 内容 | 结果 |
|---|---|---|
| 方案 B | `GET /cast?check=1` 按需计算 issues | 已修 |
| 导入后分组 | 资源库导入完成即弹窗：选已有分组 / 新建分组 / 选角色 / 跳过 | 已修（`GroupAssignDialog`） |

`GroupAssignDialog` 的行为：
- 有分组时默认选中第一个；无分组时直接进「新建」模式
- 「加入分组」→ `action=add`（已有）或先 `save` 建组再 `add`
- 「跳过」不写任何数据，图片照常留在资源库
- 加入成功后同时刷新资源列表与分组区

## 七、仍然开放

1. `add` 不做 kind↔role 硬校验（按用户判断）：改为 resolve 输出 kind/尺寸/标签 + check 给 warning，Agent 自己核对
2. 分组 id 对中文不可读（`g0f5otg`）
3. server.py 默认 1024×1024 与插件默认 896×1216 不一致（插件路径总传值，不影响；直连 `/v1/jobs` 会踩）
4. ~~cast 的 GET 每次全量 `listResources`~~ **已按方案 B 修复**：`GET /cast?check=1` 才计算 issues（资源库分组区用），创作页下拉与 `GroupAssignDialog` 走不带 check 的轻量路径，只读 `cast.json`。原描述保留如下仅供参考：**实际测量后修正描述**：成本随**导入资源数**线性增长（57 个 ≈ 16ms，估算 500 个 ≈ 140ms），**不随作品数增长**——`readJobs` 走 `GalleryIndex`，有文件监听 + 增量 + 30s 对账，不是全扫。5s 的 GET 超时在数千资源以内都不会触发，因此这是理论成本而非当前问题，优先级应降为观察项。
