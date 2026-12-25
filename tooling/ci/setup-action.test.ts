import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { verifyBuildCache } from "./setup-action";

const ROOT = resolve(import.meta.dir, "../..");
const ACTION = ".github/actions/setup/action.yml";
const KEY =
  "build-v2-${{ runner.os }}-${{ inputs.turbo-scope }}-${{ hashFiles('bun.lock', 'turbo.json', 'packages/tsconfig/**') }}-${{ github.run_id }}-${{ github.run_attempt }}";
const RESTORE =
  "build-v2-${{ runner.os }}-${{ inputs.turbo-scope }}-${{ hashFiles('bun.lock', 'turbo.json', 'packages/tsconfig/**') }}-";

function fixture(restoreKeys: string): string {
  return `name: fixture
runs:
  using: composite
  steps:
    - id: build-cache
      uses: actions/cache@55cc8345863c7cc4c66a329aec7e433d2d1c52a9
      with:
        path: |
          .turbo/cache
          packages/ui/node_modules/.cache/storybook
        key: ${KEY}
        restore-keys: |
${restoreKeys}
`;
}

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

  test("[control:S615-RESTORE-V1-SECOND] a second restore-keys line with build-v1- is rejected", () => {
    expect(verifyBuildCache(fixture(`          ${RESTORE}\n          build-v1-`))).toEqual({
      ok: false,
      violations: [
        `${ACTION}: build-cache restore-keys must not use build-v1-`,
        `${ACTION}: build-cache restore-keys must use build-v2-`,
        `${ACTION}: build-cache restore-keys must be a prefix of key`,
      ],
    });
  });

  test("[control:S615-RESTORE-PREFIX] a restore-keys line that is not a prefix of key is rejected", () => {
    expect(verifyBuildCache(fixture("          build-v2-Windows-"))).toEqual({
      ok: false,
      violations: [`${ACTION}: build-cache restore-keys must be a prefix of key`],
    });
  });

  test("[control:S615-RESTORE-V2] a restore-keys line that does not start with build-v2- is rejected", () => {
    expect(verifyBuildCache(fixture("          turbo-v1-Linux-"))).toEqual({
      ok: false,
      violations: [
        `${ACTION}: build-cache restore-keys must use build-v2-`,
        `${ACTION}: build-cache restore-keys must be a prefix of key`,
      ],
    });
  });
});
