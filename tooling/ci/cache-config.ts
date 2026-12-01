export interface CacheDocument {
  readonly file: string;
  readonly yamlText: string;
}

export type CachePolicyVerdict =
  | { readonly ok: true; readonly cacheSteps: number }
  | { readonly ok: false; readonly violations: readonly string[] };

const PINNED_CACHE_SHA = "55cc8345863c7cc4c66a329aec7e433d2d1c52a9";
const SECRET_PATTERN = /(?:^|[\s/])\.env(?:\.|\b)|secrets\.|TOKEN|PASSWORD|SECRET_KEY|PRIVATE_KEY/i;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function collectSteps(parsed: Record<string, unknown>): Record<string, unknown>[] {
  const result: Record<string, unknown>[] = [];
  if (isRecord(parsed.runs) && Array.isArray(parsed.runs.steps)) {
    for (const step of parsed.runs.steps) {
      if (isRecord(step)) result.push(step);
    }
  }
  if (isRecord(parsed.jobs)) {
    for (const job of Object.values(parsed.jobs)) {
      if (isRecord(job) && Array.isArray(job.steps)) {
        for (const step of job.steps) {
          if (isRecord(step)) result.push(step);
        }
      }
    }
  }
  return result;
}

export function verifyCachePolicy(documents: readonly CacheDocument[]): CachePolicyVerdict {
  if (documents.length === 0) {
    return { ok: false, violations: ["no cache documents provided"] };
  }

  const violations: string[] = [];
  let cacheSteps = 0;
  let hasNodeModulesCache = false;
  let hasBunStoreCache = false;
  let hasLockfileKey = false;
  let hasTurboCache = false;
  let hasSupabaseImageCache = false;

  for (const { file, yamlText } of documents) {
    let parsed: unknown;
    try {
      parsed = Bun.YAML.parse(yamlText);
    } catch {
      violations.push(`${file}: invalid YAML`);
      continue;
    }
    if (!isRecord(parsed)) {
      violations.push(`${file}: root is not a mapping`);
      continue;
    }

    const steps = collectSteps(parsed);
    for (const step of steps) {
      const uses = typeof step.uses === "string" ? step.uses : "";
      const withBlock = isRecord(step.with) ? step.with : {};

      if (uses.startsWith("actions/checkout@")) {
        if (withBlock.filter !== "blob:none") {
          violations.push(`${file}: checkout must use blobless filter: blob:none`);
        }
        if (withBlock["fetch-depth"] !== 0) {
          violations.push(`${file}: checkout must keep fetch-depth: 0 for merge-base diffs`);
        }
      }

      if (uses.startsWith("actions/cache")) {
        cacheSteps += 1;
        const expectedPrefix = `@${PINNED_CACHE_SHA}`;
        if (!uses.endsWith(expectedPrefix)) {
          violations.push(`${file}: ${uses} must pin actions/cache to ${PINNED_CACHE_SHA}`);
        }
        const key = typeof withBlock.key === "string" ? withBlock.key : "";
        const restoreKeys =
          typeof withBlock["restore-keys"] === "string" ? withBlock["restore-keys"] : "";
        const path = typeof withBlock.path === "string" ? withBlock.path : "";
        if (
          SECRET_PATTERN.test(key) ||
          SECRET_PATTERN.test(restoreKeys) ||
          SECRET_PATTERN.test(path)
        ) {
          violations.push(`${file}: cache key or path must never reference secrets or .env files`);
        }
        if (path.includes("node_modules")) {
          hasNodeModulesCache = true;
          if (key.includes("hashFiles('bun.lock'")) {
            hasLockfileKey = true;
          }
        }
        if (path.includes("~/.bun/install/cache")) {
          hasBunStoreCache = true;
        }
        if (path.includes(".turbo/cache")) {
          hasTurboCache = true;
        }
        if (path.includes("supabase-images.tar.zst")) {
          hasSupabaseImageCache = true;
        }
      }
    }
  }

  if (!hasNodeModulesCache) {
    violations.push("setup must cache node_modules");
  }
  if (!hasBunStoreCache) {
    violations.push("workflows must cache ~/.bun/install/cache");
  }
  if (!hasLockfileKey) {
    violations.push("dependency cache key must hash bun.lock");
  }
  if (!hasTurboCache) {
    violations.push("setup must cache .turbo/cache");
  }
  if (!hasSupabaseImageCache) {
    violations.push("setup-supabase must cache supabase-images.tar.zst");
  }

  if (violations.length > 0) {
    return { ok: false, violations };
  }
  return { ok: true, cacheSteps };
}
