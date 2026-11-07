import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { catalogueEditAllowed, checkBoundaries, sharedEditAllowed, sharedLane } from "./boundaries";
import { checkEnvironment } from "./env-inventory";
import { checkMigrations } from "./migration-versions";
import { checkModels } from "./model-ids";
import { gitEnv, REPO_ROOT } from "./never-name";
import { checkDoors } from "./parity/doors";
import { checkRetention } from "./retention";
import { deployFilterNotes, scaffoldNotes, workflowNotes } from "./scaffolds";
import { type GateReport, printReport, repositorySources } from "./source";
import { checkDependencies } from "./workspace-deps";

const root = resolve(Bun.argv[3] ?? REPO_ROOT);
const sources = repositorySources(root);
const name = Bun.argv[2];
let report: GateReport;
switch (name) {
  case "boundaries": {
    const contract = sources.get("docs/product/domain/context-map.md");
    if (!contract) throw new Error("missing context map");
    const scanned = await checkBoundaries(sources, contract);
    const branch =
      process.env.GITHUB_HEAD_REF?.trim() ||
      execFileSync("git", ["branch", "--show-current"], {
        encoding: "utf8",
        cwd: root,
        env: gitEnv(),
      }).trim();
    const lane = sharedLane(branch, sources, process.env.NECH_STACK_LANE);
    const diagnostics = [...scanned.diagnostics];
    for (const path of execFileSync("git", ["diff", "--name-only", "origin/main", "--"], {
      encoding: "utf8",
      cwd: root,
      env: gitEnv(),
    })
      .trim()
      .split("\n")
      .filter(Boolean)) {
      const shared =
        /^(packages\/(?:db\/src\/vocabularies\.ts|ledger\/src\/money|jobs\/|permissions\/|cache\/|ui\/|i18n\/))/.test(
          path,
        ) || /\/(?:05_private_helpers|08_functions)\.sql$/.test(path);
      if (!shared || lane === "spine") continue;
      if (lane && (await catalogueEditAllowed(path, lane, sources))) continue;
      const prior = Bun.spawnSync(["git", "show", `origin/main:${path}`], {
        cwd: root,
        env: gitEnv(),
      });
      if (
        !lane ||
        prior.exitCode !== 0 ||
        !sharedEditAllowed(prior.stdout.toString(), sources.get(path) ?? "", lane)
      )
        diagnostics.push(`${path}: shared-kernel-is-spine: change requires spine authority`);
    }
    report = { diagnostics, pending: scanned.pending };
    break;
  }
  case "env-inventory":
    report = await checkEnvironment(sources);
    break;
  case "model-ids":
    report = await checkModels(sources);
    break;
  case "retention":
    report = checkRetention(sources);
    break;
  case "workspace-deps":
    report = checkDependencies(sources);
    break;
  case "migration-versions":
    report = checkMigrations(sources);
    break;
  case "deploy-filters":
    report = {
      diagnostics: [],
      pending: deployFilterNotes(sources.get(".github/workflows/production.yml") ?? "", [
        ...sources.keys(),
      ]),
    };
    break;
  case "workflow-parity":
    report = {
      diagnostics: [],
      pending: workflowNotes(
        sources.get(".github/workflows/production.yml") ?? "",
        sources.get("apps/api/fly.toml") ?? "",
      ),
    };
    break;
  case "scaffolds":
    report = { diagnostics: [], pending: [...scaffoldNotes(sources), ...checkDoors(sources)] };
    break;
  default:
    console.error(
      "usage: bun tooling/code-gates.ts <boundaries|env-inventory|model-ids|retention|workspace-deps|migration-versions|scaffolds>",
    );
    process.exit(2);
}

printReport(report);
