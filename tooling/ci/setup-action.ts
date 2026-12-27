export type BuildCacheVerdict =
  | {
      readonly ok: true;
      readonly paths: readonly string[];
      readonly keyPrefix: string;
      readonly restorePrefix: string;
    }
  | { readonly ok: false; readonly violations: readonly string[] };

const ACTION = ".github/actions/setup/action.yml";
const REQUIRED_PATHS = [".turbo/cache", "packages/ui/node_modules/.cache/storybook"] as const;
const KEY_PREFIX = "build-v2-";
const NEXT_SEGMENT = /(^|\/)\.next(\/|$)/;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function nonemptyLines(text: string): string[] {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

function stepLabel(step: Record<string, unknown>): string {
  if (typeof step.id === "string" && step.id.trim().length > 0) return step.id.trim();
  if (typeof step.name === "string" && step.name.trim().length > 0) return step.name.trim();
  return "cache step";
}

function isCacheStep(step: Record<string, unknown>): boolean {
  const uses = typeof step.uses === "string" ? step.uses : "";
  return uses.startsWith("actions/cache") || step.id === "build-cache";
}

export function verifyBuildCache(yamlText: string): BuildCacheVerdict {
  let parsed: unknown;
  try {
    parsed = Bun.YAML.parse(yamlText);
  } catch {
    return { ok: false, violations: [`${ACTION}: invalid YAML`] };
  }
  if (!isRecord(parsed) || !isRecord(parsed.runs) || !Array.isArray(parsed.runs.steps)) {
    return { ok: false, violations: [`${ACTION}: has no runs.steps`] };
  }

  let step: Record<string, unknown> | undefined;
  const violations: string[] = [];

  for (const candidate of parsed.runs.steps) {
    if (!isRecord(candidate)) continue;
    if (candidate.id === "build-cache" && step === undefined) {
      step = candidate;
    }
    if (isCacheStep(candidate)) {
      const candidateWith = isRecord(candidate.with) ? candidate.with : {};
      const candidatePath = typeof candidateWith.path === "string" ? candidateWith.path : "";
      if (nonemptyLines(candidatePath).some((entry) => NEXT_SEGMENT.test(entry))) {
        violations.push(`${ACTION}: ${stepLabel(candidate)} must omit apps/*/.next/cache`);
      }
    }
  }
  if (step === undefined) {
    violations.push(`${ACTION}: has no build-cache step`);
    return { ok: false, violations };
  }

  const withBlock = isRecord(step.with) ? step.with : {};
  const path = typeof withBlock.path === "string" ? withBlock.path : "";
  const key = typeof withBlock.key === "string" ? withBlock.key : "";
  const restoreKeys =
    typeof withBlock["restore-keys"] === "string" ? withBlock["restore-keys"] : "";
  const paths = nonemptyLines(path);
  const restoreLines = nonemptyLines(restoreKeys);

  if (paths.join("\n") !== REQUIRED_PATHS.join("\n")) {
    violations.push(
      `${ACTION}: build-cache must list exactly .turbo/cache and the Storybook cache`,
    );
  }
  if (!key.startsWith(KEY_PREFIX)) {
    violations.push(`${ACTION}: build-cache key must use ${KEY_PREFIX}`);
  }
  if (restoreLines.length === 0) {
    violations.push(`${ACTION}: build-cache restore-keys must use ${KEY_PREFIX}`);
  }
  for (const line of restoreLines) {
    if (line.startsWith("build-v1-")) {
      violations.push(`${ACTION}: build-cache restore-keys must not use build-v1-`);
    }
    if (!line.startsWith(KEY_PREFIX)) {
      violations.push(`${ACTION}: build-cache restore-keys must use ${KEY_PREFIX}`);
    }
    if (!key.startsWith(line)) {
      violations.push(`${ACTION}: build-cache restore-keys must be a prefix of key`);
    }
  }

  if (violations.length > 0) {
    return { ok: false, violations };
  }
  const [firstRestore = ""] = restoreLines;
  return {
    ok: true,
    paths,
    keyPrefix: key.slice(0, KEY_PREFIX.length),
    restorePrefix: firstRestore.slice(0, KEY_PREFIX.length),
  };
}
