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
const REQUIRED_PATHS = [".turbo/cache", "packages/ui/node_modules/.cache/storybook"] as const;

type Fixture = {
  readonly paths?: readonly string[];
  readonly key?: string;
  readonly restoreKeys?: readonly string[];
  readonly includeBuildCache?: boolean;
  readonly turboPaths?: readonly string[];
  readonly extraSteps?: string;
};

function fixture(opts: Fixture = {}): string {
  const paths = opts.paths ?? REQUIRED_PATHS;
  const turboPaths = opts.turboPaths ?? [".turbo/cache"];
  const key = opts.key ?? KEY;
  const restoreKeys = opts.restoreKeys ?? [RESTORE];
  const pathBlock = paths.map((entry) => `          ${entry}`).join("\n");
  const turboPathBlock = turboPaths.map((entry) => `          ${entry}`).join("\n");
  const restoreBlock = restoreKeys.map((entry) => `          ${entry}`).join("\n");
  const buildCache =
    opts.includeBuildCache === false
      ? ""
      : `    - id: build-cache
      uses: actions/cache@55cc8345863c7cc4c66a329aec7e433d2d1c52a9
      with:
        path: |
${pathBlock}
        key: ${key}
        restore-keys: |
${restoreBlock}
`;
  const extraSteps = opts.extraSteps ?? "";
  return `name: fixture
runs:
  using: composite
  steps:
    - id: turbo-cache
      uses: actions/cache@55cc8345863c7cc4c66a329aec7e433d2d1c52a9
      with:
        path: |
${turboPathBlock}
        key: turbo-v1-Linux-
        restore-keys: |
          turbo-v1-Linux-
${buildCache}${extraSteps}`;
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

  test("[control:S615-NEXT-DASHBOARD] apps/dashboard/.next/cache in build-cache is rejected", () => {
    expect(
      verifyBuildCache(
        fixture({
          paths: [
            ".turbo/cache",
            "apps/dashboard/.next/cache",
            "packages/ui/node_modules/.cache/storybook",
          ],
        }),
      ),
    ).toEqual({
      ok: false,
      violations: [
        `${ACTION}: build-cache must omit apps/*/.next/cache`,
        `${ACTION}: build-cache must list exactly .turbo/cache and the Storybook cache`,
      ],
    });
  });

  test("[control:S615-NEXT-BARE] a bare .next/cache path in build-cache is rejected", () => {
    expect(
      verifyBuildCache(
        fixture({
          paths: [".turbo/cache", ".next/cache", "packages/ui/node_modules/.cache/storybook"],
        }),
      ),
    ).toEqual({
      ok: false,
      violations: [
        `${ACTION}: build-cache must omit apps/*/.next/cache`,
        `${ACTION}: build-cache must list exactly .turbo/cache and the Storybook cache`,
      ],
    });
  });

  test("[control:S615-NEXT-TURBO] .next/cache in turbo-cache is rejected", () => {
    expect(
      verifyBuildCache(
        fixture({
          turboPaths: [".turbo/cache", "apps/website/.next/cache"],
        }),
      ),
    ).toEqual({
      ok: false,
      violations: [`${ACTION}: turbo-cache must omit apps/*/.next/cache`],
    });
  });

  test("[control:S615-NEXT-STEP] .next/cache in a new cache step is rejected", () => {
    expect(
      verifyBuildCache(
        fixture({
          extraSteps: `    - id: next-cache
      uses: actions/cache@55cc8345863c7cc4c66a329aec7e433d2d1c52a9
      with:
        path: apps/docs/.next/cache
        key: next-v1-Linux-
`,
        }),
      ),
    ).toEqual({
      ok: false,
      violations: [`${ACTION}: next-cache must omit apps/*/.next/cache`],
    });
  });

  test("[control:S615-NEXT-SAVE-STEP] .next/cache in an unnamed actions/cache/save step is rejected", () => {
    expect(
      verifyBuildCache(
        fixture({
          extraSteps: `    - uses: actions/cache/save@55cc8345863c7cc4c66a329aec7e433d2d1c52a9
      with:
        path: apps/website/.next/cache
        key: next-save-v1-Linux-
`,
        }),
      ),
    ).toEqual({
      ok: false,
      violations: [`${ACTION}: cache step must omit apps/*/.next/cache`],
    });
  });

  test("[control:S615-NEXT-PARENT-APP] apps/website/.next in turbo-cache is rejected", () => {
    expect(
      verifyBuildCache(
        fixture({
          turboPaths: [".turbo/cache", "apps/website/.next"],
        }),
      ),
    ).toEqual({
      ok: false,
      violations: [`${ACTION}: turbo-cache must omit apps/*/.next/cache`],
    });
  });

  test("[control:S615-NEXT-PARENT-GLOB] apps/*/.next in turbo-cache is rejected", () => {
    expect(
      verifyBuildCache(
        fixture({
          turboPaths: [".turbo/cache", "apps/*/.next"],
        }),
      ),
    ).toEqual({
      ok: false,
      violations: [`${ACTION}: turbo-cache must omit apps/*/.next/cache`],
    });
  });

  test("[control:S615-NEXT-PARENT-RECURSIVE] apps/*/.next/** in turbo-cache is rejected", () => {
    expect(
      verifyBuildCache(
        fixture({
          turboPaths: [".turbo/cache", "apps/*/.next/**"],
        }),
      ),
    ).toEqual({
      ok: false,
      violations: [`${ACTION}: turbo-cache must omit apps/*/.next/cache`],
    });
  });

  test("[control:S615-NEXT-SAFE-PATH] paths without a .next segment are allowed in cache steps", () => {
    expect(
      verifyBuildCache(
        fixture({
          turboPaths: [
            ".turbo/cache",
            "my-next-app/dist",
            "apps/.next-cache/dist",
            "apps/foo.next/dist",
            "apps/xnext/dist",
          ],
        }),
      ),
    ).toEqual({
      ok: true,
      paths: [".turbo/cache", "packages/ui/node_modules/.cache/storybook"],
      keyPrefix: "build-v2-",
      restorePrefix: "build-v2-",
    });
  });

  test("[control:S615-MISSING-TURBO] a missing .turbo/cache path is rejected", () => {
    expect(
      verifyBuildCache(fixture({ paths: ["packages/ui/node_modules/.cache/storybook"] })),
    ).toEqual({
      ok: false,
      violations: [`${ACTION}: build-cache must list exactly .turbo/cache and the Storybook cache`],
    });
  });

  test("[control:S615-MISSING-STORYBOOK] a missing Storybook cache path is rejected", () => {
    expect(verifyBuildCache(fixture({ paths: [".turbo/cache"] }))).toEqual({
      ok: false,
      violations: [`${ACTION}: build-cache must list exactly .turbo/cache and the Storybook cache`],
    });
  });

  test("[control:S615-EXTRA-PATH] an unexpected extra cache path is rejected", () => {
    expect(
      verifyBuildCache(
        fixture({
          paths: [".turbo/cache", "packages/ui/node_modules/.cache/storybook", "tmp/extra-cache"],
        }),
      ),
    ).toEqual({
      ok: false,
      violations: [`${ACTION}: build-cache must list exactly .turbo/cache and the Storybook cache`],
    });
  });

  test("[control:S615-KEY-V1] a build-v1- key is rejected", () => {
    expect(
      verifyBuildCache(
        fixture({
          key: "build-v1-${{ runner.os }}-${{ inputs.turbo-scope }}-${{ hashFiles('bun.lock', 'turbo.json', 'packages/tsconfig/**') }}-${{ github.run_id }}-${{ github.run_attempt }}",
        }),
      ),
    ).toEqual({
      ok: false,
      violations: [
        `${ACTION}: build-cache key must use build-v2-`,
        `${ACTION}: build-cache restore-keys must be a prefix of key`,
      ],
    });
  });

  test("[control:S615-KEY-PREFIX] a key with build-v2- not at the start is rejected", () => {
    expect(
      verifyBuildCache(
        fixture({
          key: `x-${KEY}`,
        }),
      ),
    ).toEqual({
      ok: false,
      violations: [
        `${ACTION}: build-cache key must use build-v2-`,
        `${ACTION}: build-cache restore-keys must be a prefix of key`,
      ],
    });
  });

  test("[control:S615-RESTORE-V1-FIRST] a first restore-keys line with build-v1- is rejected", () => {
    expect(verifyBuildCache(fixture({ restoreKeys: ["build-v1-"] }))).toEqual({
      ok: false,
      violations: [
        `${ACTION}: build-cache restore-keys must not use build-v1-`,
        `${ACTION}: build-cache restore-keys must use build-v2-`,
        `${ACTION}: build-cache restore-keys must be a prefix of key`,
      ],
    });
  });

  test("[control:S615-RESTORE-V1-SECOND] a second restore-keys line with build-v1- is rejected", () => {
    expect(verifyBuildCache(fixture({ restoreKeys: [RESTORE, "build-v1-"] }))).toEqual({
      ok: false,
      violations: [
        `${ACTION}: build-cache restore-keys must not use build-v1-`,
        `${ACTION}: build-cache restore-keys must use build-v2-`,
        `${ACTION}: build-cache restore-keys must be a prefix of key`,
      ],
    });
  });

  test("[control:S615-RESTORE-PREFIX] a restore-keys line that is not a prefix of key is rejected", () => {
    expect(verifyBuildCache(fixture({ restoreKeys: ["build-v2-Windows-"] }))).toEqual({
      ok: false,
      violations: [`${ACTION}: build-cache restore-keys must be a prefix of key`],
    });
  });

  test("[control:S615-RESTORE-SCOPE] a second restore-keys line with a mismatched scope is rejected", () => {
    expect(
      verifyBuildCache(fixture({ restoreKeys: [RESTORE, "build-v2-${{ runner.os }}-other-"] })),
    ).toEqual({
      ok: false,
      violations: [`${ACTION}: build-cache restore-keys must be a prefix of key`],
    });
  });

  test("[control:S615-RESTORE-V2] a restore-keys line that does not start with build-v2- is rejected", () => {
    expect(verifyBuildCache(fixture({ restoreKeys: ["turbo-v1-Linux-"] }))).toEqual({
      ok: false,
      violations: [
        `${ACTION}: build-cache restore-keys must use build-v2-`,
        `${ACTION}: build-cache restore-keys must be a prefix of key`,
      ],
    });
  });

  test("[control:S615-RESTORE-EMPTY] empty restore-keys is rejected", () => {
    expect(verifyBuildCache(fixture({ restoreKeys: [] }))).toEqual({
      ok: false,
      violations: [`${ACTION}: build-cache restore-keys must use build-v2-`],
    });
  });

  test("[control:S615-MISSING-RUNS] YAML without runs.steps is rejected", () => {
    expect(verifyBuildCache("name: fixture\n")).toEqual({
      ok: false,
      violations: [`${ACTION}: has no runs.steps`],
    });
  });

  test("[control:S615-MISSING-STEP] a missing build-cache step is rejected", () => {
    expect(verifyBuildCache(fixture({ includeBuildCache: false }))).toEqual({
      ok: false,
      violations: [`${ACTION}: has no build-cache step`],
    });
  });

  test("[control:S615-INVALID-YAML] invalid YAML is rejected", () => {
    expect(verifyBuildCache(":\n  - [")).toEqual({
      ok: false,
      violations: [`${ACTION}: invalid YAML`],
    });
  });
});
