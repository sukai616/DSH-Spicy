import { resolveConfig } from "./resolved-config.js";
import { expandCastArgs, loadCastCatalog, type CastExpansion } from "./cast.js";
import type { Worker } from "./worker.js";

/**
 * 生成工具的 `cast` 参数入口：把分组名展开成参考图与提示词。
 * 只在确实带了 cast 时读盘，普通文生图不受影响。
 */
export async function withCast(
  worker: Worker,
  args: Record<string, any>,
): Promise<{ args: Record<string, any>; expansion?: CastExpansion }> {
  const hasCast = args.cast !== undefined && args.cast !== null && args.cast !== "";
  if (!hasCast) {
    // 这些参数只在配合 cast 时有意义；没有 cast 会被 generationPayload 白名单
    // 静默丢掉，出图结果和预期完全不符却不报错——必须在入口拦住。
    const orphans = ["pose", "extra", "roles", "tags", "per_role"].filter(
      (key) => args[key] !== undefined,
    );
    if (orphans.length)
      throw Error(
        `这些参数只在配合 cast 时有效：${orphans.join("、")}。请补上 cast="分组名"，或移除它们`,
      );
    return { args };
  }
  const config = resolveConfig(worker.transportConfig());
  const { book, catalog } = await loadCastCatalog(worker.directory(), config);
  const expansion = expandCastArgs(args, book, catalog);
  return { args: expansion.args, expansion };
}
