import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { type CacheDocument, verifyCachePolicy } from "./cache-config";

const ROOT = resolve(import.meta.dir, "../..");

function loadDocs(): CacheDocument[] {
  return [
    ".github/workflows/check.yml",
    ".github/actions/setup/action.yml",
    ".github/actions/setup-supabase/action.yml",
  ].map((file) => ({
    file,
    yamlText: readFileSync(resolve(ROOT, file), "utf8"),
  }));
}

describe("CI cache and blobless checkout policy", () => {
  test("[control:CI-CACHE-POLICY] check.yml and setup actions satisfy blobless, pinned, secret-free cache policy", () => {
    const verdict = verifyCachePolicy(loadDocs());
    expect(verdict).toEqual({ ok: true, cacheSteps: expect.any(Number) });
    if (verdict.ok) {
      expect(verdict.cacheSteps).toBeGreaterThanOrEqual(4);
    }
  });

  test("rejects secrets or .env in cache paths/keys, unpinned cache action, and non-blobless checkout", () => {
    const docs = loadDocs();

    const withEnvPath = docs.map((doc) =>
      doc.file === ".github/actions/setup/action.yml"
        ? {
            ...doc,
            yamlText: doc.yamlText.replace("node_modules\n", "node_modules\n          .env\n"),
          }
        : doc,
    );
    expect(verifyCachePolicy(withEnvPath)).toEqual({
      ok: false,
      violations: [
        ".github/actions/setup/action.yml: cache key or path must never reference secrets or .env files",
      ],
    });

    const unpinnedCache = docs.map((doc) =>
      doc.file === ".github/workflows/check.yml"
        ? {
            ...doc,
            yamlText: doc.yamlText.replace(
              "actions/cache@55cc8345863c7cc4c66a329aec7e433d2d1c52a9",
              "actions/cache@v4",
            ),
          }
        : doc,
    );
    expect(verifyCachePolicy(unpinnedCache)).toEqual({
      ok: false,
      violations: [
        ".github/workflows/check.yml: actions/cache@v4 must pin actions/cache to 55cc8345863c7cc4c66a329aec7e433d2d1c52a9",
      ],
    });

    const shallowClone = docs.map((doc) =>
      doc.file === ".github/workflows/check.yml"
        ? { ...doc, yamlText: doc.yamlText.replace("filter: blob:none", "filter: tree:0") }
        : doc,
    );
    expect(verifyCachePolicy(shallowClone)).toEqual({
      ok: false,
      violations: [".github/workflows/check.yml: checkout must use blobless filter: blob:none"],
    });
  });
});
