import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { gitEnv } from "./never-name";

// Source: DZ-95 and ADR 0027 D3.
export const PROOF_PATHS = [
  ".astack/proof.json",
  "formal/**",
  ".github/workflows/**",
  ".github/actions/**",
  ".astack/actions/**",
  "tooling/gates.ts",
  "tooling/merge/**",
  "tooling/proof-scope.ts",
  "tooling/proof-scope.test.ts",
  "tooling/docs-check.test.ts",
  "tooling/docs-check/**",
  "tooling/ledger.ts",
  "tooling/ledger.test.ts",
  "tooling/conflict-markers.ts",
  "tooling/conflict-markers.test.ts",
  "tooling/never-build.ts",
  "tooling/never-build.test.ts",
  "tooling/never-name.ts",
  "tooling/never-name.test.ts",
  "tooling/licenses.ts",
  "tooling/licenses.test.ts",
  "tooling/markdown.ts",
  "tooling/forecast/calendar.ts",
  "tooling/forecast/graph.ts",
  "tooling/forecast/samples.ts",
] as const;

export type ChangedPaths = readonly string[];

export type ProofScope =
  | { readonly kind: "required"; readonly paths: ChangedPaths }
  | { readonly kind: "not_required" };

export type BaseRef =
  | { readonly kind: "base"; readonly ref: string }
  | { readonly kind: "refused"; readonly reason: string };

const GLOBS = PROOF_PATHS.map((path) => new Bun.Glob(path));

export function proofScope(changed: ChangedPaths): ProofScope {
  const paths = changed.filter((path) => GLOBS.some((glob) => glob.match(path)));
  return paths.length === 0 ? { kind: "not_required" } : { kind: "required", paths };
}

export function baseRef(event: string, before: string, parents: number): BaseRef {
  if (event === "pull_request") {
    return parents === 2
      ? { kind: "base", ref: "HEAD^1" }
      : {
          kind: "refused",
          reason: `a pull_request run checks out the merge commit of the PR, and HEAD has ${parents} parents`,
        };
  }
  if (event === "push") {
    return /^[0-9a-f]{40}$/.test(before) && !/^0+$/.test(before)
      ? { kind: "base", ref: before }
      : { kind: "refused", reason: `a push run needs the commit before the push, not "${before}"` };
  }
  return { kind: "refused", reason: `the event "${event}" names no base` };
}

function git(args: readonly string[]): string {
  return execFileSync("git", args, { encoding: "utf8", env: gitEnv() });
}

function changedSince(ref: string): ChangedPaths {
  return git(["diff", "--name-only", "--no-renames", "-z", `${ref}...HEAD`])
    .split("\0")
    .filter((path) => path !== "");
}

function report(scope: ProofScope, ref: string, changed: number): readonly string[] {
  switch (scope.kind) {
    case "required":
      return [
        `change-proof: required (DZ-95): ${scope.paths.length} of ${changed} paths changed since ${ref} are a gate, a proof record or a formal model:`,
        ...scope.paths.map((path) => `  ${path}`),
      ];
    case "not_required":
      return [
        `change-proof: not required (DZ-95): none of the ${changed} paths changed since ${ref} is a gate, a proof record or a formal model`,
      ];
    default: {
      const unknown: never = scope;
      return unknown;
    }
  }
}

function main(event: string, before: string): number {
  const parents = git(["rev-list", "--parents", "-n", "1", "HEAD"]).trim().split(" ").length - 1;
  const base = baseRef(event, before, parents);
  if (base.kind === "refused") {
    console.error(`change-proof: ${base.reason}`);
    return 1;
  }
  const changed = changedSince(base.ref);
  const scope = proofScope(changed);
  console.log(report(scope, base.ref, changed.length).join("\n"));
  const output = process.env.GITHUB_OUTPUT;
  if (output !== undefined && output !== "") {
    appendFileSync(output, `required=${scope.kind === "required"}\n`);
  }
  return 0;
}

if (import.meta.main) {
  process.exit(main(process.argv[2] ?? "", process.argv[3] ?? ""));
}
