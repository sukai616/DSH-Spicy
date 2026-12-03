---
name: studio-creation
description: Route a DSH creative request to the right Qwen Image workflow — plain text-to-image, multi-reference editing, masked inpaint, or reusable character groups. Pass an actual image attachment or resource id between tools.
whenToUse: 用户要求解释创作插件用法、选择出图路线、把参考图接进编辑、复用固定角色，或问「这个功能该用哪条流程」时使用。
---

# 创作入口：把请求路由到正确的出图路线

只请求安装、连服务器或检查权重时，使用 `studio-model-setup`。用户只要提示词或画面方案时，直接交付文字。开始创作后按以下路线选择。

- **纯文生图**。直接 `qwen_generate_image(prompt=完整描述)`。默认 3:4 中档 896×1216、8 步、`text_encoder=full`。
- **参考编辑 / 换装 / 改画风**。先用 `qwen_image_import` 拿到资源 ID，`qwen_image_resources` 确认 `reference_edit.supported`，再 `qwen_generate_image(source_image_id=..., reference_mode="edit")`。不要传 `change_strength`。
- **多图参考（脸 + 身材 + 服装）**。`source_image_ids=[...]` 2–8 张 + `reference_mode="edit"`，prompt 里用 `<image1>`、`<image2>` 指代。有姿势图时姿势图必须排第一。
- **局部重绘**。`source_image_id` + `mask_image_id`，白色区域重画、黑色保留。不与 `change_strength` 同用。
- **固定角色反复出图**。先把素材归成「分组」（`qwen_image_cast`）：一个人的脸、身材、穿搭、场景放进同一组，按 role 分桶。之后 `qwen_generate_image(cast="名字")` 即可，不要手拼 ID。
- **批量试稿**。`qwen_image_batch(jobs=[...])`，一次最多 100 条，服务端串行执行；提交后立刻返回 ID，用 `qwen_image_jobs` 查进度。

**在路线之间怎么判断**：问自己「要不要锁住某个具体的人或物」。要锁就用 `edit` / `cast`；不锁就走纯文生图或风格 LoRA。**不要自创 LoRA 组合**，走 `qwen-image` 技能里的意图表。

**交接规则**：图片以附件形式回到对话，或返回 32 位任务 ID。拿它做下一轮时，`source_image_id` 用任务 ID 或资源 ID，**不要用文件路径**。

例：「用德妮的脸配抖音A 的身材，画一张跪在浴室门口的。」→ 先 `qwen_image_cast(action="list")` 确认分组存在 → `qwen_generate_image(cast="德妮", extra="抖音A", prompt="……姿势与场景……")`。
