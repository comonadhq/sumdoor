import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { isTransactionalProcedure } from "@sumdoor/api/init";
import { DOOR_META } from "@sumdoor/api/meta";
import { buildRegistry } from "@sumdoor/api/registry";
import { appRouter } from "@sumdoor/api/trpc";
import { CLI_COMMANDS, type CliCommandEntry, renderCommandsSnapshot } from "@sumdoor/cli/commands";
import { PORTAL_ONLY, type PortalOnlyRow } from "@sumdoor/permissions/portal-only";

// Source: ADR 0006 D4, D7, D8, D9; DZ-77, DZ-79, DZ-81; B05/S5 contract.
export const REPO_ROOT = resolve(import.meta.dir, "../..");
export const REPORT_PATH = join(REPO_ROOT, "tooling/parity/report.md");
export const OPTOUTS_SNAPSHOT_PATH = join(REPO_ROOT, "tooling/parity/opt-outs.snapshot.json");
export const CLI_SNAPSHOT_PATH = join(REPO_ROOT, "packages/cli/src/__snapshots__/commands.json");

export type ParityVerdict =
  "all doors" | "recorded" | "rest only" | "no cli" | "forbidden door" | "gap";

export const FATAL_VERDICTS: ReadonlySet<ParityVerdict> = new Set([
  "rest only",
  "no cli",
  "forbidden door",
  "gap",
]);

export type ProcedureSummary = Readonly<{
  readonly path: string;
  readonly type: "query" | "mutation" | "subscription";
  readonly hasRest: boolean;
  readonly restMethod?: string | undefined;
  readonly restPath?: string | undefined;
  readonly restBinary: boolean;
  readonly hasMcp: boolean;
  readonly mcpTool?: string | undefined;
  readonly scope?: string | undefined;
  readonly destructiveHint: boolean;
  readonly confirm: boolean;
  readonly preOnboarding: boolean;
  readonly deletionGrace: boolean;
  readonly plan?: string | undefined;
  readonly transactionalRung: boolean;
}>;

export type ParityRow = Readonly<{
  readonly procedure: string;
  readonly type: "query" | "mutation" | "subscription";
  readonly rest: string;
  readonly mcp: string;
  readonly cli: string;
  readonly scope: string;
  readonly verdict: ParityVerdict;
  readonly reason: string;
}>;

export type OptOutSnapshots = Readonly<{
  readonly preOnboarding: readonly string[];
  readonly deletionGrace: readonly string[];
  readonly planNone: readonly string[];
}>;

export type ParityResult = Readonly<{
  readonly rows: readonly ParityRow[];
  readonly optOuts: OptOutSnapshots;
  readonly problems: readonly string[];
  readonly counts: Readonly<Record<ParityVerdict, number>>;
}>;

type ProcedureType = "query" | "mutation" | "subscription";

type InspectableProcedure = {
  readonly _def: {
    readonly procedure: true;
    readonly type: ProcedureType;
    readonly meta?: unknown;
  };
};

function isProcedureType(value: unknown): value is ProcedureType {
  return value === "query" || value === "mutation" || value === "subscription";
}

function isProcedure(value: unknown): value is InspectableProcedure {
  if (typeof value !== "function" || !("_def" in value)) return false;
  const def: unknown = value._def;
  if (typeof def !== "object" || def === null) return false;
  return "procedure" in def && def.procedure === true && "type" in def && isProcedureType(def.type);
}

/** Walks a tRPC router and extracts the parity metadata for every procedure. */
export function extractProcedures(
  router: Parameters<typeof buildRegistry>[0],
): readonly ProcedureSummary[] {
  buildRegistry(router);
  const summaries: ProcedureSummary[] = [];
  for (const [path, raw] of Object.entries(router._def.procedures)) {
    if (!isProcedure(raw)) continue;
    const parsedMeta = DOOR_META.safeParse(raw._def.meta ?? {});
    const meta = parsedMeta.success ? parsedMeta.data : {};
    const rawMeta =
      typeof raw._def.meta === "object" && raw._def.meta !== null ? raw._def.meta : {};
    const deletionGrace = "deletionGrace" in rawMeta && rawMeta.deletionGrace === true;
    const plan = "plan" in rawMeta && typeof rawMeta.plan === "string" ? rawMeta.plan : undefined;
    summaries.push({
      path,
      type: raw._def.type,
      hasRest: meta.rest !== undefined,
      restMethod: meta.rest?.method,
      restPath: meta.rest?.path,
      restBinary: meta.rest?.binary === true,
      hasMcp: meta.mcp !== undefined,
      mcpTool: meta.mcp?.tool,
      scope: meta.scope,
      destructiveHint: meta.mcp?.destructiveHint === true,
      confirm: meta.mcp?.confirm === true,
      preOnboarding: meta.preOnboarding === true,
      deletionGrace,
      plan,
      transactionalRung: isTransactionalProcedure(raw),
    });
  }
  return summaries.sort((a, b) => a.path.localeCompare(b.path));
}

function findPortalOnlyRow(
  path: string,
  portalOnly: readonly PortalOnlyRow[],
): PortalOnlyRow | undefined {
  let bestWildcard: PortalOnlyRow | undefined;
  let bestPrefixLength = -1;
  for (const row of portalOnly) {
    if (row.procedure === path) return row;
    if (row.procedure.endsWith(".*")) {
      const prefix = row.procedure.slice(0, -1);
      if (path.startsWith(prefix) && prefix.length > bestPrefixLength) {
        bestWildcard = row;
        bestPrefixLength = prefix.length;
      }
    }
  }
  return bestWildcard;
}

/** Evaluates ADR 0006 D9 four-door parity, static I13 checks, and Space-state opt-out sets. */
export function evaluateDoorParity(input: {
  readonly procedures: readonly ProcedureSummary[];
  readonly portalOnly: readonly PortalOnlyRow[];
  readonly cliCommands: readonly CliCommandEntry[];
}): ParityResult {
  const cliByOp = new Map<string, CliCommandEntry>();
  const cliByCommand = new Map<string, string>();
  const problems: string[] = [];

  for (const entry of input.cliCommands) {
    if (cliByOp.has(entry.operationId)) {
      problems.push(`duplicate CLI command inventory row for ${entry.operationId}`);
    }
    cliByOp.set(entry.operationId, entry);
    const existingOp = cliByCommand.get(entry.command);
    if (existingOp !== undefined && existingOp !== entry.operationId) {
      problems.push(
        `duplicate CLI command "${entry.command}" mapped by both ${existingOp} and ${entry.operationId}`,
      );
    } else {
      cliByCommand.set(entry.command, entry.operationId);
    }
  }

  const counts: Record<ParityVerdict, number> = {
    "all doors": 0,
    recorded: 0,
    "rest only": 0,
    "no cli": 0,
    "forbidden door": 0,
    gap: 0,
  };

  const rows: ParityRow[] = [];
  const procedureSet = new Set<string>();
  const preOnboarding: string[] = [];
  const deletionGrace: string[] = [];
  const planNone: string[] = [];

  for (const proc of input.procedures) {
    procedureSet.add(proc.path);
    if (proc.preOnboarding) preOnboarding.push(proc.path);
    if (proc.deletionGrace) deletionGrace.push(proc.path);
    if (proc.type === "mutation" && proc.plan === "none") planNone.push(proc.path);

    const portalRow = findPortalOnlyRow(proc.path, input.portalOnly);
    const cli = cliByOp.get(proc.path);
    const hasCli = cli !== undefined;

    let verdict: ParityVerdict;
    let reason = "";

    if (portalRow?.kind === "portal_only") {
      if (proc.hasRest || proc.hasMcp || hasCli) {
        verdict = "forbidden door";
        reason = `portal_only (${portalRow.procedure}) is also mounted on REST, MCP, or CLI`;
      } else if (portalRow.reason.trim() === "") {
        verdict = "gap";
        reason = `portal_only row ${portalRow.procedure} has no reason`;
      } else {
        verdict = "recorded";
        reason = `portal_only: ${portalRow.reason}`;
      }
    } else if (portalRow?.kind === "binary_deviation") {
      if (portalRow.reason.trim() === "") {
        verdict = "gap";
        reason = `binary_deviation row ${portalRow.procedure} has no reason`;
      } else if (!proc.hasRest) {
        verdict = "gap";
        reason = "binary_deviation procedure is missing REST descriptor";
      } else if (!proc.restBinary) {
        verdict = "gap";
        reason = "binary_deviation procedure must declare rest.binary: true";
      } else if (!proc.hasMcp) {
        verdict = "rest only";
        reason = "REST descriptor has no MCP tool";
      } else if (!hasCli) {
        verdict = "no cli";
        reason = "REST and MCP doors exist without a CLI command";
      } else {
        verdict = "recorded";
        reason = `binary_deviation: ${portalRow.reason}`;
      }
    } else {
      if (proc.restBinary) {
        verdict = "gap";
        reason = "rest.binary: true requires a binary_deviation row in PORTAL_ONLY";
      } else if (!proc.hasRest && !proc.hasMcp) {
        verdict = "gap";
        reason = "tRPC procedure has no REST/MCP/CLI door and no PORTAL_ONLY row";
      } else if (proc.hasRest && !proc.hasMcp) {
        verdict = "rest only";
        reason = "REST descriptor has no MCP tool";
      } else if (!proc.hasRest && proc.hasMcp) {
        verdict = "gap";
        reason = "MCP tool has no REST twin";
      } else if (!hasCli) {
        verdict = "no cli";
        reason = "REST and MCP doors exist without a CLI command";
      } else {
        verdict = "all doors";
        reason = "tRPC + REST + MCP + CLI";
      }
    }

    counts[verdict] += 1;
    if (FATAL_VERDICTS.has(verdict)) {
      problems.push(`${proc.path}: verdict=${verdict} (${reason})`);
    }
    if (proc.destructiveHint && !proc.confirm) {
      problems.push(`${proc.path}: I13 violation — destructiveHint requires confirm: true`);
    }
    if (proc.type === "mutation" && !proc.transactionalRung) {
      problems.push(`${proc.path}: I13 violation — mutation is not built on a transactional rung`);
    }
    if (cli !== undefined && (cli.confirm === true) !== proc.confirm) {
      problems.push(`${proc.path}: CLI command ${cli.command} and the Door disagree on confirm`);
    }
    if (cli !== undefined && proc.hasRest) {
      if (cli.method !== proc.restMethod || cli.path !== proc.restPath) {
        problems.push(
          `${proc.path}: CLI command ${cli.command} (${cli.method} ${cli.path}) disagrees with REST (${proc.restMethod} ${proc.restPath})`,
        );
      }
      if (proc.scope !== undefined && cli.scope !== proc.scope) {
        problems.push(
          `${proc.path}: CLI command ${cli.command} scope (${cli.scope}) disagrees with door scope (${proc.scope})`,
        );
      }
    }

    rows.push({
      procedure: proc.path,
      type: proc.type,
      rest: proc.hasRest ? `${proc.restMethod} /v1${proc.restPath}` : "—",
      mcp: proc.mcpTool ?? "—",
      cli: cli ? `sumdoor ${cli.command}` : "—",
      scope: proc.scope ?? "—",
      verdict,
      reason,
    });
  }

  for (const entry of input.cliCommands) {
    if (!procedureSet.has(entry.operationId)) {
      problems.push(
        `orphan CLI command "${entry.command}" references unknown procedure ${entry.operationId}`,
      );
    }
  }

  return {
    rows,
    optOuts: {
      preOnboarding: preOnboarding.sort(),
      deletionGrace: deletionGrace.sort(),
      planNone: planNone.sort(),
    },
    problems,
    counts,
  };
}

export function renderOptOutsSnapshot(optOuts: OptOutSnapshots): string {
  return `${JSON.stringify(optOuts, null, 2)}\n`;
}

export function renderParityReport(result: ParityResult): string {
  const lines: string[] = [
    "# Doors Parity Report",
    "",
    "Generated by `bun tooling/parity/doors.ts --write` (ADR 0006 D9). Do not edit by hand.",
    "",
    "## Summary",
    "",
    "| Verdict | Count | Fatal |",
    "|---|---|---|",
    `| \`all doors\` | ${result.counts["all doors"]} | no |`,
    `| \`recorded\` | ${result.counts.recorded} | no |`,
    `| \`rest only\` | ${result.counts["rest only"]} | yes |`,
    `| \`no cli\` | ${result.counts["no cli"]} | yes |`,
    `| \`forbidden door\` | ${result.counts["forbidden door"]} | yes |`,
    `| \`gap\` | ${result.counts.gap} | yes |`,
    "",
    "## Procedures",
    "",
    "| Procedure | Type | REST | MCP | CLI | Scope | Verdict | Reason |",
    "|---|---|---|---|---|---|---|---|",
  ];
  for (const row of result.rows) {
    lines.push(
      `| \`${row.procedure}\` | ${row.type} | ${row.rest === "—" ? "—" : `\`${row.rest}\``} | ${row.mcp === "—" ? "—" : `\`${row.mcp}\``} | ${row.cli === "—" ? "—" : `\`${row.cli}\``} | ${row.scope === "—" ? "—" : `\`${row.scope}\``} | \`${row.verdict}\` | ${row.reason} |`,
    );
  }
  lines.push(
    "",
    "## Space-state opt-out sets (ADR 0006 D7)",
    "",
    `- \`preOnboarding\`: ${result.optOuts.preOnboarding.length === 0 ? "(none)" : result.optOuts.preOnboarding.map((p) => `\`${p}\``).join(", ")}`,
    `- \`deletionGrace\`: ${result.optOuts.deletionGrace.length === 0 ? "(none)" : result.optOuts.deletionGrace.map((p) => `\`${p}\``).join(", ")}`,
    `- \`planNone\`: ${result.optOuts.planNone.length === 0 ? "(none)" : result.optOuts.planNone.map((p) => `\`${p}\``).join(", ")}`,
    "",
  );
  return lines.join("\n");
}

export function evaluateCurrentTree(): ParityResult {
  const procedures = extractProcedures(appRouter);
  return evaluateDoorParity({
    procedures,
    portalOnly: PORTAL_ONLY,
    cliCommands: CLI_COMMANDS,
  });
}

function sameJsonDocument(actualText: string, expected: unknown): boolean {
  try {
    return JSON.stringify(JSON.parse(actualText)) === JSON.stringify(expected);
  } catch {
    return false;
  }
}

function readOptionalText(path: string): string | undefined {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
}

export type CheckTreePaths = Readonly<{
  readonly cliSnapshotPath?: string | undefined;
  readonly reportPath?: string | undefined;
  readonly optOutsSnapshotPath?: string | undefined;
}>;

export function checkCurrentTree(paths: CheckTreePaths = {}): readonly string[] {
  const cliSnapshotPath = paths.cliSnapshotPath ?? CLI_SNAPSHOT_PATH;
  const reportPath = paths.reportPath ?? REPORT_PATH;
  const optOutsSnapshotPath = paths.optOutsSnapshotPath ?? OPTOUTS_SNAPSHOT_PATH;

  const result = evaluateCurrentTree();
  const problems = [...result.problems];

  const sortedCommands = [...CLI_COMMANDS].sort((a, b) =>
    a.operationId.localeCompare(b.operationId),
  );
  const actualCliSnapshot = readOptionalText(cliSnapshotPath);
  if (actualCliSnapshot === undefined) {
    problems.push(
      "packages/cli/src/__snapshots__/commands.json is missing; run bun tooling/parity/doors.ts --write",
    );
  } else if (!sameJsonDocument(actualCliSnapshot, sortedCommands)) {
    problems.push("packages/cli/src/__snapshots__/commands.json is stale");
  }

  const expectedReport = renderParityReport(result);
  const actualReport = readOptionalText(reportPath);
  if (actualReport === undefined) {
    problems.push("tooling/parity/report.md is missing; run bun tooling/parity/doors.ts --write");
  } else if (actualReport !== expectedReport) {
    problems.push("tooling/parity/report.md is stale; run bun tooling/parity/doors.ts --write");
  }

  const actualOptOuts = readOptionalText(optOutsSnapshotPath);
  if (actualOptOuts === undefined) {
    problems.push(
      "tooling/parity/opt-outs.snapshot.json is missing; run bun tooling/parity/doors.ts --write",
    );
  } else if (!sameJsonDocument(actualOptOuts, result.optOuts)) {
    problems.push(
      "tooling/parity/opt-outs.snapshot.json is stale; run bun tooling/parity/doors.ts --write",
    );
  }
  return problems;
}

if (import.meta.main) {
  const mode = process.argv[2] ?? "--check";
  if (mode === "--write") {
    const result = evaluateCurrentTree();
    writeFileSync(CLI_SNAPSHOT_PATH, renderCommandsSnapshot(CLI_COMMANDS));
    writeFileSync(REPORT_PATH, renderParityReport(result));
    writeFileSync(OPTOUTS_SNAPSHOT_PATH, renderOptOutsSnapshot(result.optOuts));
    if (result.problems.length > 0) {
      console.error(result.problems.join("\n"));
      process.exit(1);
    }
    console.log(
      `parity:doors: wrote report (${result.counts["all doors"]} all doors, ${result.counts.recorded} recorded, 0 gaps)`,
    );
    process.exit(0);
  }
  if (mode === "--check") {
    const problems = checkCurrentTree();
    if (problems.length > 0) {
      console.error(`parity:doors failed:\n${problems.map((p) => `- ${p}`).join("\n")}`);
      process.exit(1);
    }
    const result = evaluateCurrentTree();
    console.log(
      `parity:doors: PASS (${result.counts["all doors"]} all doors, ${result.counts.recorded} recorded, 0 gaps, 0 no cli)`,
    );
    process.exit(0);
  }
  console.error(`Unknown argument "${mode}". Expected --check or --write.`);
  process.exit(2);
}
