import type { Context } from "@deepseek-ai/cordis";
import { defineTool } from "@deepseek-ai/dsh-tools";
import type {} from "@deepseek-ai/dsh-attachment";
import { readFile } from "node:fs/promises";
import { setTimeout as wait } from "node:timers/promises";
import { readJob, imagePath } from "./storage.js";
import { active } from "./shared.js";
import { recordInvocation } from "./invocations.js";
import type { Worker } from "./worker.js";
import { generationParameters } from "./generation-parameters.js";
import { registerWorkspaceTools } from "./workspace-tools.js";
import { registerStatusTool } from "./status-tool.js";
import { registerGalleryTools } from "./gallery-tool.js";
import { registerBatchTool } from "./batch-tool.js";
import { registerCastTool } from "./cast-tool.js";
import { withCast } from "./cast-expand.js";
import { registerScoreTool } from "./score-tool.js";
import { registerRerollTool } from "./reroll-tool.js";
import { generationPayload, newJobId, validateGeneration, type GenerationArgs } from "./generation-request.js";
import { registerPlanTool } from "./plan-tool.js";
import { getPlan, planArguments, recordPlanJob } from "./plans.js";
import { requireGate } from "./confirm-gate.js";

const { prompt: promptParameter, ...settingParameters } = generationParameters;
// plan_id 调用不带 prompt，所以这里的 prompt 不是必填；没有 plan_id 时由 execute 检查。
const { required: _required, ...optionalPrompt } = promptParameter;
export function registerTools(ctx: Context, worker: Worker) {
  registerStatusTool(ctx, worker);
  registerWorkspaceTools(ctx, worker);
  registerCastTool(ctx, worker);
  registerGalleryTools(ctx, worker);
  registerBatchTool(ctx, worker);
  registerScoreTool(ctx, worker);
  registerRerollTool(ctx, worker);
  registerPlanTool(ctx, worker);
  ctx.tools.register(
    defineTool({
      name: "qwen_generate_image",
      description:
        "Default DSH image-generation route: generate with this tool so the conversation, live progress and gallery stay synchronized. When the user confirmed a plan from qwen_image_plan, pass only plan_id (and option) — nothing else. Advanced settings (explicit LoRA, ControlNet, mask, non-default sampling) may open a DSH approval dialog depending on the 生图前确认 setting; for those, recommend them with qwen_image_plan(action=propose) first. Create images with the configured local Qwen Image or self-hosted server. Use for requests to draw, illustrate, make a poster/product image, or generate a picture (画一张、配图、生图). To make a variation of a previous result while retaining its composition, pass that result's source_image_id and change_strength (local or Qwen gateway). Describe the complete desired image, not just an edit instruction. source_image_id alone is strength-based img2img. For style transfer or instruction edits, query capabilities and use reference_mode=edit on supported local MFLUX or an updated Qwen gateway, with full desired edits and no change_strength; legacy variation may reconstruct the original photo. Check qwen_image_resources reference_edit.supported first. Local editing requires MFLUX with QwenImage21Edit and a complete vision-capable checkpoint. Native editing requires linear and dimensions divisible by32, and cannot combine with masks/ControlNet. For a web URL, local file or conversation reference attachment, first call qwen_image_import and use its returned id; no manual gallery import or downloader script is needed. For two to eight reference images in one edit, pass source_image_ids (local MLX or the Qwen remote gateway), reference_mode=edit, and address them as <image1>, <image2>, … in the prompt; do not combine with change_strength, mask or ControlNet. The local Mac backend runs the Turbo checkpoint (8 steps, no CFG): it rejects negative_prompt and any guidance other than 1, so rewrite unwanted elements as positive wording. Negative prompts and guidance above 1 only apply to the remote quality mode or a local base-weight deployment, where the worker raises guidance to 2.5 if a negative prompt is supplied with the default guidance. scheduler is supported locally and on the Qwen gateway; query qwen_image_resources for remote_capabilities, since ordinary Images servers may support text-to-image only. lora_paths / lora_scales stack LoRAs on the base model. controlnet_image_id pins composition and pose from a control image, where structure comes from the control image and content from the prompt. mask_image_id performs masked inpainting over source_image_id: white mask areas are redrawn from the prompt while black areas are copied from the source resized to output dimensions. Returns a visible image attachment plus an id for follow-up variations. Selected Mac assets are synchronized and cached automatically on the configured Qwen gateway; do not invent Windows paths or upload files with scripts. Use qwen_image_resources for real LoRA paths and imported image ids; use qwen_image_presets to list/load/save advanced settings. Preset configuration alone must not trigger generation. For a quick draft on the remote gateway only, pass image_mode=turbo; the local backend is already Turbo and rejects image_mode. No shell, manual server startup, file search, or manual skill installation is needed. If an accepted task times out, query qwen_image_status with its full id; never resubmit or switch to a standalone script automatically.",
      timeoutMs: 1200000,
      parameters: {
        cast: { type: "string", description: "Resource-library group name, id or alias — one group holds one subject's whole material set (3 faces, 2 bodies, a scene…), bucketed by role inside. Append `:role1|role2` to make this group contribute only those roles, e.g. cast=\"角色A:face\" + extra=\"角色B:body|pose\" mixes one group's face with another group's body and pose. Expands to its images in role order (pose → face → body → outfit → scene → style), forces reference_mode=edit, substitutes {{face}}/{{body}} placeholders and prefixes one prompt sentence per role; default LoRAs and size apply when not given. Do not combine with source_image_id / source_image_ids. Manage groups with qwen_image_cast." },
        pose: { type: "string", description: "Only with cast: a pose group name or a 32-character control asset id. Its pose image is placed first as <image1>, which is required for edit mode to keep an exact pose." },
        extra: { type: "string", description: "Only with cast: comma-separated extra group names whose members are merged into the main group (e.g. a separate scene group)." },
        roles: { type: "array", items: { type: "string" }, description: "Only with cast: restrict to these roles (pose/face/body/outfit/scene/style). Omit to use one image per role." },
        tags: { type: "array", items: { type: "string" }, description: "Only with cast: pick only members carrying any of these free-form tags. Tags are for human lookup and never enter the prompt." },
        per_role: { type: "integer", description: "Only with cast: how many images per role, default 1 (max 8 total). One per role is enough; raising it can exceed the 8-image limit." },
        plan_id: { type: "string", description: "Run a plan from qwen_image_plan exactly as proposed or as the user adjusted it in the panel. When given, pass no other generation parameters." },
        option: { type: "integer", description: "With plan_id: 0-based option index; defaults to the option the user confirmed (or the only option)." },
        prompt: { ...optionalPrompt, description: promptParameter.description + " Required unless plan_id is given." },
        ...settingParameters,
      },
      output: {
        schema: {
          type: "object",
          additionalProperties: false,
          properties: {
            id: { type: "string", required: true },
            attachment: {
              type: "object",
              required: true,
              additionalProperties: false,
              properties: {
                attachmentId: { type: "string", required: true },
                mediaType: { type: "string", required: true },
                bytes: { type: "integer", required: true },
                width: { type: "integer", required: true },
                height: { type: "integer", required: true },
                name: { type: "string" },
                originalDimensions: {
                  type: "object",
                  additionalProperties: false,
                  properties: {
                    width: { type: "integer", required: true },
                    height: { type: "integer", required: true },
                  },
                },
              },
            },
          },
        },
        presentationMeta: (args, value) => ({
          kind: "qwen-studio",
          id: value.id,
          prompt: args.prompt ?? "按已确认方案生成",
          attachment: value.attachment,
        }),
        render: (_args, value) => [
          {
            type: "text",
            text: `图像任务${value.id}已完成。图片已自动入库并附在对话中，无需搜索或重新读取。`,
          },
          {
            type: "image",
            attachment:
              value.attachment as import("@deepseek-ai/dsh-attachment").ImageAttachmentRef,
          },
        ],
      },
      async execute(rawArgs, exec) {
        let source = rawArgs as Record<string, any>,
          planId: string | undefined;
        if (source.plan_id !== undefined) {
          const plan = await getPlan(worker.directory(), source.plan_id);
          if (!plan) throw Error("方案不存在或已过期；先用 qwen_image_plan(action=\"propose\") 提出方案");
          source = planArguments(plan, source).args;
          planId = plan.id;
        }
        await requireGate(worker, "qwen_generate_image", rawArgs as Record<string, any>, String(exec.callId));
        if (typeof source.prompt !== "string" || !source.prompt.trim())
          throw Error("缺少 prompt；或传 plan_id 使用已确认的方案");
        const expanded = await withCast(worker, source);
        const args = expanded.args as unknown as GenerationArgs;
        validateGeneration(args);
        const id = newJobId(),
          dir = worker.directory(),
          // The conversation progress card keys on the prompt it saw in the call;
          // a plan call carries no prompt, so it keys on the plan id instead.
          progressKey = planId ? `plan:${planId}` : args.prompt;
        await recordInvocation(
          dir,
          exec.callId,
          progressKey,
          id,
          undefined,
          exec.agent?.id ?? "",
        );
        try {
          await worker.post("/v1/jobs", generationPayload(args, id), true);
          if (planId) await recordPlanJob(dir, planId, id).catch(() => {});
        } catch (error) {
          await recordInvocation(
            dir,
            exec.callId,
            progressKey,
            id,
            error instanceof Error ? error.message : String(error),
            exec.agent?.id ?? "",
          );
          throw Error(`提交任务 ${id} 未确认：${error instanceof Error ? error.message : String(error)}。先用 qwen_image_status 查询该 ID，勿自动重试或运行脚本。`);
        }
        const started = Date.now();
        while (Date.now() - started < 20 * 60 * 1000) {
          if (exec.signal.aborted)
            throw Error(`等待已取消，任务 ${id} 仍保留；用 qwen_image_status 查询或在图像中取消。`);
          const job = await readJob(dir, id);
          if (job && !active(job)) {
            if (job.status !== "complete")
              throw Error(`任务 ${id}：${job.error ?? job.status}。可用 qwen_image_status 查看，勿自动换脚本或重复提交。`);
            const data = await readFile(await imagePath(dir, id));
            const attachment = await ctx.attachments.saveImage({
              data,
              mediaType: "image/png",
              name: `qwen-${id.slice(0, 8)}.png`,
            });
            return { id, attachment };
          }
          try { await wait(1000, undefined, { signal: exec.signal }); }
          catch { throw Error(`等待已取消，任务 ${id} 仍保留；用 qwen_image_status 查询或在图像中取消。`); }
        }
        throw Error(
          `等待超时，任务 ${id} 仍保留；用 qwen_image_status 查询，不要重复提交或改跑脚本。`,
        );
      },
      presentResult: (_args, result) => ({
        card: "generic",
        title: "图像",
        content: result.content,
      }),
    }),
  );
}
