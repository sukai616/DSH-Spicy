export const generationParameters = {
        image_mode: { type: "string", description: "Remote Qwen gateway only (the local MLX worker rejects it): turbo selects the dedicated Turbo checkpoint with a fixed 8-step schedule; quality selects the base model. Omit to use the plugin settings. Turbo accepts plain positive text only: no reference images, LoRA or advanced controls. Never pass this on the local Mac backend; the local checkpoint is already Turbo." },
        prompt: {
          type: "string",
          required: true,
          description:
            "Visual description: subject, composition, lighting, style and exact text if needed. Describe what the image contains in positive terms; the local Turbo backend has no negative prompt.",
        },
        width: {
          type: "integer",
          description: "Width in pixels, 256–4096, multiple of 16 (32 for reference_mode=edit); default 896 (3:4 medium). On the local 24GB Mac, keep total pixels at or below about 6.5MP (2560×2560): larger sizes finish all steps and then fail with Metal out-of-memory while decoding.",
        },
        height: {
          type: "integer",
          description:
            "Height in pixels, 256–4096, multiple of 16 (32 for reference_mode=edit); default 1216 (3:4 medium). Same total-pixel limit as width.",
        },
        steps: {
          type: "integer",
          description: "Sampling steps 1–60, default 8. The local checkpoint is distilled Turbo with 8 steps as its design point; raising it adds quantization noise, not detail. Leave at 8 unless the user explicitly asks otherwise.",
        },
        seed: {
          type: "integer",
          description: "Optional reproducible seed 0–4294967295.",
        },
        source_image_ids: {
          type: "array",
          items: { type: "string" },
          description: "Qwen 2.1 native multi-image edit: 2–8 imported image ids, supported on both the local MLX backend and the Qwen remote gateway. Use only with reference_mode=edit; the prompt addresses them as <image1>, <image2>, …. The first id is the edit starting image (put a pose reference first). Do not combine with source_image_id, change_strength, mask or ControlNet.",
        },
        source_image_id: {
          type: "string",
          description:
            "Optional real 32-character image id from qwen_image_import, qwen_image_resources or an earlier qwen_generate_image result. Import new URLs/files/attachments with qwen_image_import first. Img2img on local or the Qwen gateway; never invent an id or pass a filesystem path. Omit for a new composition.",
        },
        change_strength: {
          type: "number",
          description:
            "Only with source_image_id and variation mode (never edit): variation strength 0.05–0.95, default 0.45. Lower preserves more of the source; higher changes more. Not a guarantee of exact local edits.",
        },
        reference_mode: {
          type: "string",
          description: "variation (default, preserves old presets) uses partial denoising and change_strength; edit uses native Qwen 2.1 image+text reference conditioning and samples from pure noise with all configured steps (8 on Turbo) instead of partial denoising, for instruction/style edits. edit requires supported local MFLUX with a complete vision-capable checkpoint or the updated Qwen remote gateway, source_image_id or source_image_ids, linear scheduler and dimensions divisible by 32; do not supply change_strength, mask or ControlNet. Query qwen_image_resources reference_edit.supported for the current backend. Use edit for watercolor/style transfer or requested changes; variation may strongly reconstruct the photo despite a different prompt. Edit does not guarantee exact pixel preservation.",
        },
        negative_prompt: {
          type: "string",
          description:
            "Not supported on the local Turbo backend: the request is rejected, so omit it there and rewrite the unwanted element as a positive description. Only the remote quality mode (or a local base-weight deployment) uses it, and then it raises guidance to 2.5 (about 2× slower) when guidance is left at 1. For Qwen-Image-Edit an empty negative prompt is recommended; if you must use one, keep it to a few targeted terms.",
        },
        guidance: {
          type: "number",
          description:
            "True CFG strength 1–10, default 1. The local Turbo backend only accepts 1 and rejects anything else. Higher values apply only on the remote quality mode or a local base-weight deployment, where plain text-to-image also needs a nonempty negative_prompt. Not a general quality control.",
        },
        scheduler: {
          type: "string",
          description:
            "Local or Qwen gateway: linear (default), flow_match_euler_discrete, or seedvr2_euler. Use linear unless the user requests another supported scheduler; edit, ControlNet and masks require linear.",
        },
        text_encoder: {
          type: "string",
          description:
            "Local text-encoder tier. full (default) loads the complete Qwen3-VL-8B encoder — required for Chinese prompts, rendered text/numerals, and any image the user will keep; small loads a Qwen3.5-0.8B substitute with a 158M text-fusion adapter, which saves about 5GB peak memory and runs faster but is English-only, loses detail, and can render numerals wrong. Switching tiers reloads the model, so keep one tier per batch. reference_mode=edit, ControlNet and masks always use full. Omit to use full.",
        },
        lora_paths: {
          type: "array",
          items: { type: "string" },
          description:
            "Local or Qwen gateway: absolute paths of 1–8 LoRA .safetensors files, stacked on the base model. The files must exist and live under one of the allowed LoRA roots. Pair with lora_scales. Take paths only from qwen_image_resources; extra LoRAs dilute identity, so follow the combinations in the qwen-image skill.",
        },
        lora_scales: {
          type: "array",
          items: { type: "number" },
          description:
            "One weight per lora_paths entry, 0.0–2.0. Omit to use 1.0 for every entry (the panel default is 0.8). Use weights compatible with the specific LoRA; do not invent paths.",
        },
        controlnet_image_id: {
          type: "string",
          description:
            "Local or Qwen gateway: 32-character id of an imported or gallery control image (line art, Canny, depth, pose). Structure comes from the control image and content from the prompt, so it pins composition and pose. ControlNet has no identity input, so it cannot keep a face. Import new control images with qwen_image_import(kind=control) or select an existing id with qwen_image_resources; never invent an id or pass a filesystem path.",
        },
        controlnet_strength: {
          type: "number",
          description:
            "Only with controlnet_image_id: 0.0–1.0, default 1.0 (strongest, copies the control image almost literally); 0 turns the control off. Tested pose-skeleton starting point is 0.45–0.5.",
        },
        mask_image_id: {
          type: "string",
          description:
            "Inpaint on local or Qwen gateway. 32-character id of an imported or gallery mask where white is redrawn from the prompt and black is preserved. Import new masks with qwen_image_import(kind=mask). Requires source_image_id as the source image; black areas are copied from the source at output size. Do not pass change_strength with a mask. The mask path runs on the ControlNet-Union variant (the checkpoint must include Union weights; a separate controlnet_image_id is optional). It uses the default linear scheduler, and source_image_id with ControlNet requires a mask. It cannot be combined with reference_mode=edit and does not preserve identity, so never repaint a face with it.",
        },
      } as const;
