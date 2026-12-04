import { describe, expect, test } from "vitest";
import { validateGeneration } from "../src/generation-request.js";
import type { GenerationArgs } from "../src/generation-parameters.js";

/** 参数报错要自带解法：撞到错的 Agent 不该回查文档才知道单张用哪个参数。 */
const ids = (n: number) => Array.from({ length: n }, (_, i) => String(i).padStart(32, "a"));
const base = { prompt: "x", reference_mode: "edit" as const, width: 512, height: 768 };

describe("reference count validation", () => {
  test("2–8 images in the plural parameter are accepted", () => {
    for (const n of [2, 3, 8]) expect(() => validateGeneration({ ...base, source_image_ids: ids(n) })).not.toThrow();
  });

  test("one image in the plural parameter points to the singular parameter", () => {
    expect(() => validateGeneration({ ...base, source_image_ids: ids(1) }))
      .toThrow(/source_image_id（单数）.*source_image_ids 数组/);
  });

  test("more than eight still reports the 2–8 range with the remedy", () => {
    expect(() => validateGeneration({ ...base, source_image_ids: ids(9) }))
      .toThrow(/2–8.*source_image_id（单数）/);
  });

  test("a single image through the singular parameter is legal", () => {
    expect(() => validateGeneration({ ...base, source_image_id: ids(1)[0] })).not.toThrow();
  });

  test("the two parameters remain mutually exclusive", () => {
    expect(() => validateGeneration({ ...base, source_image_id: ids(1)[0], source_image_ids: ids(2) }))
      .toThrow(/只能二选一/);
  });
});
