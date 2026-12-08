import { readFile, mkdir, realpath } from "node:fs/promises";
import { join } from "node:path";
import { atomicJSON } from "./storage.js";
import { presetValues } from "./presets.js";
import type { CreationDraft } from "./client/creation-draft.js";

/**
 * The advanced-settings panel's current draft, mirrored to the plugin backend
 * so the agent can read it ("按面板当前设置出图") and the agent can hand a plan
 * back to the panel for adjustment. The browser keeps its own localStorage copy;
 * this file is the shared one.
 */
export interface PanelDraftState {
  revision: number;
  updated_at: number;
  /** Who wrote the latest draft: the panel itself or the agent (plan → panel). */
  from: "panel" | "agent";
  draft: CreationDraft;
  /** Set when the draft came from an agent plan that is waiting for the user. */
  pending_plan?: { id: string; option: number; label: string };
}

const file = (dir: string) => join(dir, "state", "panel-draft.json");

/** Same field rules as presets, plus the prompt text. Rejects connection settings or unknown keys. */
export function panelDraft(input: unknown): CreationDraft {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw Error("面板草稿格式无效");
  const { prompt, missingResources: _, ...values } = input as Record<string, unknown>;
  if (prompt !== undefined && (typeof prompt !== "string" || prompt.length > 16000)) throw Error("画面描述无效");
  return { ...presetValues(values), prompt: typeof prompt === "string" ? prompt : "" };
}

export async function readPanelDraft(dir: string): Promise<PanelDraftState | null> {
  try {
    const data = JSON.parse(await readFile(file(dir), "utf8")) as PanelDraftState;
    return { ...data, draft: panelDraft(data.draft) };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

let queue: Promise<unknown> = Promise.resolve();
export function writePanelDraft(
  dir: string,
  input: unknown,
  options: {
    from: "panel" | "agent";
    pendingPlan?: PanelDraftState["pending_plan"] | null;
  },
): Promise<PanelDraftState> {
  const next = queue
    .catch(() => {})
    .then(async () => {
      const draft = panelDraft(input),
        previous = await readPanelDraft(dir).catch(() => null);
      // A panel write keeps the agent's pending plan until it is confirmed or
      // explicitly cleared (null); an agent write replaces it.
      const pending =
        options.pendingPlan === null
          ? undefined
          : (options.pendingPlan ?? previous?.pending_plan);
      const state: PanelDraftState = {
        revision: (previous?.revision ?? 0) + 1,
        updated_at: Date.now(),
        from: options.from,
        draft,
        ...(pending ? { pending_plan: pending } : {}),
      };
      const folder = join(dir, "state");
      await mkdir(folder, { recursive: true });
      if ((await realpath(folder)) !== join(await realpath(dir), "state"))
        throw Error("面板草稿目录不可使用符号链接");
      await atomicJSON(file(dir), state);
      return state;
    });
  queue = next;
  return next;
}
