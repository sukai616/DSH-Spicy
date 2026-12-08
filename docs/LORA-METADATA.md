# LoRA 说明文件

在 LoRA 的 `.safetensors` 旁边放一个同名 `.json`，Agent 就知道这个 LoRA 是干什么的、什么时候该推荐、权重给多少。三个 LoRA 目录都会读：`<图库>/assets/loras`（导入的）、`<图库>/loras`、设置里的自定义 LoRA 目录。

没有说明文件的 LoRA 照常可用，只是 `qwen_image_resources` 里会标 `documented: false`，方案检查会提醒“用途靠文件名推断”。

## 示例

`clay-style.safetensors` 旁边放 `clay-style.json`：

```json
{
  "name": "黏土雕塑风格",
  "description": "把画面转成黏土雕塑质感",
  "use_cases": ["黏土风格化", "风格化插画"],
  "trigger_words": ["Transform the image into a clay sculpture style"],
  "default_scale": 1.0,
  "modes": ["txt2img"],
  "exclusive": true,
  "notes": "不要叠加到锁身份的 edit 路线"
}
```

触发词、作者等信息常常写在 `.safetensors` 文件头的元数据里（`trigger_word`、`ss_output_name` 等），可以先看那里再写说明。

## 字段

所有字段都可选；格式不对的字段会被忽略，整份 JSON 解析失败时资源列表会给出警告。

| 字段 | 类型 | 用途 |
|---|---|---|
| `name` | 字符串 | 显示名，替代文件名 |
| `description` | 字符串 | 一句话说明它改变画面的什么（写了它才算“有说明”） |
| `use_cases` | 字符串数组 | 适合的需求，Agent 用它匹配用户的话 |
| `trigger_words` | 字符串数组 | 必须出现在提示词里的触发词；方案里缺了会警告 |
| `default_scale` | 0–2 | 推荐权重 |
| `scale_range` | `[最小, 最大]` | 已知可用的权重范围；超出会警告 |
| `modes` | 数组 | 验证过的模式：`txt2img`、`variation`、`edit`、`controlnet`、`inpaint`；不在其中会警告 |
| `exclusive` | 布尔 | `true` 表示应单独使用，和别的 LoRA 叠加会警告 |
| `conflicts` | 字符串数组 | 不能同时用的 LoRA（文件名去掉扩展名，或显示名） |
| `pairs_with` | 字符串数组 | 常一起用的 LoRA |
| `notes` | 字符串 | 其他注意事项，原样给 Agent |

说明只影响 Agent 的推荐和方案里的警告，不会替用户自动选 LoRA，也不会拦下用户明确要求的组合。导入 LoRA 时插件写的同名 `.json` 里的 `name` 仍然生效，其余字段可以手动补充。

## 从网上下载新的 LoRA

库里没有合适的 LoRA 时，Agent 会用网页搜索找 Qwen-Image-2.1 的 LoRA，把候选写进方案让你选。你选中后它调用 `qwen_image_import(kind="lora", url=…)` 下载，DSH 会先弹确认框：

- 只接受 Hugging Face（含 hf-mirror.com）、Civitai、ModelScope 上的 `.safetensors` 文件；模型页地址会自动换成下载地址（Civitai 需要带 `modelVersionId`）。
- 文件最大 2GB，下载最长 30 分钟；需要登录的模型、或网络连不上模型站时会失败，这时在浏览器下载后把本机路径告诉 Agent 即可。
- 能确定是旧版 Qwen-Image（2509/2512/Edit）、Flux、SD 的 LoRA 会直接拒绝；认不出层名的给出警告，建议先小图试。
- 下载的 LoRA 放在 `<图库>/assets/loras/`，模型卡上的用途、触发词、权重和来源地址会写进它的说明文件。

## 和确认流程的关系

插件设置「Agent 生图前确认」默认为“用到高级设置时确认”。Agent 要用 LoRA、结构控制、局部重绘或非默认采样时，会先用 `qwen_image_plan` 给出 1–3 套方案（对话里显示为方案卡片），你可以：

- 点「用这个方案」确认，然后回复任意内容让 Agent 生成；
- 点「在面板中调整」，到图像工坊 → 高级设置里改，点「确认方案并完成」；
- 直接用文字回复选择或修改意见；不改就生成时，DSH 会再弹一次确认框。

已确认的方案 24 小时内可以直接复用，不再询问。
