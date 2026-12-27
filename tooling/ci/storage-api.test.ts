import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { type StorageApiSources, verifyStorageApi } from "./storage-api";

const ROOT = resolve(import.meta.dir, "../..");
const read = (path: string) => readFileSync(resolve(ROOT, path), "utf8");

const REAL: StorageApiSources = {
  setupAction: read(".github/actions/setup-supabase/action.yml"),
  checkYaml: read(".github/workflows/check.yml"),
  productionYaml: read(".github/workflows/production.yml"),
};

function swapped(text: string, from: string, to: string): string {
  if (text.split(from).length !== 2)
    throw new Error(`expected exactly one ${JSON.stringify(from)}`);
  return text.replace(from, () => to);
}

function swappedInJob(yaml: string, job: string, from: string, to: string): string {
  const start = yaml.indexOf(`\n  ${job}:\n`);
  const at = yaml.indexOf(from, start);
  if (start < 0 || at < 0) throw new Error(`no ${JSON.stringify(from)} in job ${job}`);
  return `${yaml.slice(0, at)}${to}${yaml.slice(at + from.length)}`;
}

const EXCLUDE = "--exclude realtime,";
const SETUP_STEP = "      - uses: ./.github/actions/setup-supabase\n";
const STEPS = "    steps:\n";
const RESET_STEP = "    - name: supabase db reset\n";
const START_STEP = "    - name: supabase start with the Storage API\n";
const PROBE_STEP = "    - name: Storage API answers\n";
const URL_EXPORT = `        echo "SUPABASE_URL=$url" >> "$GITHUB_ENV"\n`;
const KEY_EXPORT = `        echo "SUPABASE_SECRET_KEY=$key" >> "$GITHUB_ENV"\n`;

function probeBeforeReset(action: string): string {
  const reset = action.indexOf(RESET_STEP);
  const probe = action.indexOf(PROBE_STEP);
  if (reset < 0 || probe < reset) throw new Error("expected the reset step before the probe step");
  return `${action.slice(0, reset)}${action.slice(probe)}${action.slice(reset, probe)}`;
}

describe("the Storage API in the gate jobs", () => {
  test("[control:T39-STORAGE-STARTS] each job that runs database tests starts the one stack that serves Storage", () => {
    expect(verifyStorageApi(REAL)).toEqual({
      ok: true,
      jobs: ["check.yml db-test", "check.yml db-integrity", "production.yml gates"],
    });
  });

  test.each([
    {
      defect: "an exclusion of storage-api",
      setupAction: swapped(REAL.setupAction, EXCLUDE, `${EXCLUDE}storage-api,`),
      violations: ["setup-supabase must not exclude storage-api"],
    },
    {
      defect: "an exclusion of the gateway and of the service that gives the keys",
      setupAction: swapped(REAL.setupAction, EXCLUDE, `${EXCLUDE}kong,gotrue,`),
      violations: [
        "setup-supabase must not exclude kong",
        "setup-supabase must not exclude gotrue",
      ],
    },
    {
      defect: "an exclusion in a second --exclude",
      setupAction: swapped(REAL.setupAction, EXCLUDE, `-x storage-api ${EXCLUDE}`),
      violations: ["setup-supabase must not exclude storage-api"],
    },
    {
      defect: "an exclusion in a -x with no space",
      setupAction: swapped(REAL.setupAction, EXCLUDE, `-xstorage-api ${EXCLUDE}`),
      violations: ["setup-supabase must not exclude storage-api"],
    },
    {
      defect: "a name that the CLI does not know",
      setupAction: swapped(REAL.setupAction, EXCLUDE, "--exclude real-time,"),
      violations: ["setup-supabase excludes real-time, which Supabase CLI 2.117.0 does not know"],
    },
    {
      defect: "a start of Postgres only",
      setupAction: swapped(REAL.setupAction, "supabase start\n", "supabase db start\n"),
      violations: ["setup-supabase must run supabase start exactly once"],
    },
    {
      defect: "a start that accepts an unhealthy service",
      setupAction: swapped(REAL.setupAction, EXCLUDE, `--ignore-health-check ${EXCLUDE}`),
      violations: ["setup-supabase must not set --ignore-health-check"],
    },
    {
      defect: "a start that an input can skip",
      setupAction: swapped(
        REAL.setupAction,
        `${START_STEP}      if: \${{ !cancelled() }}\n`,
        `${START_STEP}      if: \${{ !cancelled() && inputs.run-reset == 'true' }}\n`,
      ),
      violations: [
        "setup-supabase must start the stack in each job and fail the job when it cannot",
      ],
    },
    {
      defect: "a probe that cannot fail its job",
      setupAction: swapped(
        REAL.setupAction,
        PROBE_STEP,
        `${PROBE_STEP}      continue-on-error: true\n`,
      ),
      violations: [
        "setup-supabase must read the vault bucket in each job and fail the job when it cannot",
      ],
    },
    {
      defect: "a start that hides its failure",
      setupAction: swapped(REAL.setupAction, "vector,supavisor\n", "vector,supavisor || true\n"),
      violations: [
        "setup-supabase must start the stack in each job and fail the job when it cannot",
      ],
    },
    {
      defect: "a probe that hides its failure",
      setupAction: swapped(REAL.setupAction, ".public == false'\n", ".public == false' || true\n"),
      violations: [
        "setup-supabase must read the vault bucket in each job and fail the job when it cannot",
      ],
    },
    {
      defect: "a probe that accepts an HTTP error",
      setupAction: swapped(REAL.setupAction, "curl --fail ", "curl "),
      violations: ["setup-supabase must read the vault bucket with curl --fail"],
    },
    {
      defect: "a probe that accepts another bucket",
      setupAction: swapped(REAL.setupAction, "jq -e ", "jq "),
      violations: ["setup-supabase must check the vault bucket with jq -e"],
    },
    {
      defect: "a probe that exports no URL",
      setupAction: swapped(REAL.setupAction, URL_EXPORT, ""),
      violations: ["setup-supabase must export SUPABASE_URL"],
    },
    {
      defect: "a probe that exports no secret key",
      setupAction: swapped(REAL.setupAction, KEY_EXPORT, ""),
      violations: ["setup-supabase must export SUPABASE_SECRET_KEY"],
    },
    {
      defect: "no probe of the vault bucket",
      setupAction: swapped(REAL.setupAction, "/storage/v1/bucket/vault", "/auth/v1/health"),
      violations: ["setup-supabase must read the vault bucket through the Storage API"],
    },
    {
      defect: "a probe before the reset, which restarts Storage",
      setupAction: probeBeforeReset(REAL.setupAction),
      violations: ["setup-supabase must read the vault bucket after supabase db reset"],
    },
  ])("refuses $defect", ({ setupAction, violations }) => {
    expect(verifyStorageApi({ ...REAL, setupAction })).toEqual({ ok: false, violations });
  });

  test.each([
    {
      defect: "a db-test job with no stack",
      sources: {
        checkYaml: swappedInJob(REAL.checkYaml, "db-test", SETUP_STEP, "      - run: 'true'\n"),
      },
      violations: ["check.yml db-test must use setup-supabase before its database tests"],
    },
    {
      defect: "a stack in gates that starts under another condition than its tests",
      sources: {
        productionYaml: swappedInJob(
          REAL.productionYaml,
          "gates",
          `${SETUP_STEP}        if: \${{ !cancelled() && steps.check_status.outputs.already_green == 'false' }}\n`,
          `${SETUP_STEP}        if: \${{ github.event_name == 'push' }}\n`,
        ),
      },
      violations: ["production.yml gates must start its stack under the condition of its tests"],
    },
    {
      defect: "a second way to start a stack in a hosted job",
      sources: {
        productionYaml: swappedInJob(
          REAL.productionYaml,
          "migrate",
          STEPS,
          `${STEPS}      - run: supabase db start\n`,
        ),
      },
      violations: ["production.yml migrate must start a local stack only through setup-supabase"],
    },
    {
      defect: "an e2e shard with no stack",
      sources: {
        checkYaml: `${REAL.checkYaml}\n  e2e:\n    runs-on: ubuntu-latest\n    steps:\n      - run: bunx playwright test --shard 1/2\n`,
      },
      violations: ["check.yml e2e must use setup-supabase before its database tests"],
    },
  ])("refuses $defect", ({ sources, violations }) => {
    expect(verifyStorageApi({ ...REAL, ...sources })).toEqual({ ok: false, violations });
  });

  test.each([
    "bun run test:e2e",
    "bun run e2e",
    "bun --filter @sumdoor/dashboard e2e",
    "bunx turbo run e2e:shard --filter=@sumdoor/dashboard",
  ])("refuses %s in a job with no stack", (run) => {
    const checkYaml = `${REAL.checkYaml}\n  e2e:\n    runs-on: ubuntu-latest\n    steps:\n      - run: ${run}\n`;
    expect(verifyStorageApi({ ...REAL, checkYaml })).toEqual({
      ok: false,
      violations: ["check.yml e2e must use setup-supabase before its database tests"],
    });
  });

  test("accepts a job with no stack that only names an e2e path", () => {
    const checkYaml = `${REAL.checkYaml}\n  screens:\n    runs-on: ubuntu-latest\n    steps:\n      - run: bun tooling/screenshots/upload.ts apps/dashboard/e2e/screens\n`;
    expect(verifyStorageApi({ ...REAL, checkYaml })).toEqual(verifyStorageApi(REAL));
  });

  test("refuses a workflow with no database test and a file that is not valid YAML", () => {
    expect(verifyStorageApi({ ...REAL, checkYaml: "jobs: {}\n" })).toEqual({
      ok: false,
      violations: ["check.yml runs no database test"],
    });
    expect(verifyStorageApi({ ...REAL, productionYaml: "jobs: [\n" })).toEqual({
      ok: false,
      violations: ["production.yml is not valid YAML"],
    });
  });
});
