import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { verifyBuildCache } from "./setup-action";

const ROOT = resolve(import.meta.dir, "../..");
const ACTION = ".github/actions/setup/action.yml";

describe("CI setup action build cache", () => {
  test("[control:S615-BUILD-CACHE] build-cache omits .next/cache, keeps turbo and Storybook, and uses build-v2-", () => {
    const yamlText = readFileSync(resolve(ROOT, ACTION), "utf8");
    expect(verifyBuildCache(yamlText)).toEqual({
      ok: true,
      paths: [".turbo/cache", "packages/ui/node_modules/.cache/storybook"],
      keyPrefix: "build-v2-",
      restorePrefix: "build-v2-",
    });
  });
});
