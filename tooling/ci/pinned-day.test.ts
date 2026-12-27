import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { SEEDED_TODAY } from "@sumdoor/supabase";

import { type PinnedDaySources, verifyPinnedDay } from "./pinned-day";

const ROOT = resolve(import.meta.dir, "../..");
const read = (path: string) => readFileSync(resolve(ROOT, path), "utf8");

const REAL: PinnedDaySources = {
  seededToday: SEEDED_TODAY,
  envExample: read(".env.example"),
  checkYaml: read(".github/workflows/check.yml"),
  productionYaml: read(".github/workflows/production.yml"),
};

const PIN_LINE = `SUMDOOR_TODAY=${SEEDED_TODAY}\n`;
const CHECK_PIN = `  SUMDOOR_TODAY: "${SEEDED_TODAY}"\n`;
const GATES_PIN = `      SUMDOOR_TODAY: "${SEEDED_TODAY}"\n`;

function without(text: string, line: string): string {
  if (text.split(line).length !== 2)
    throw new Error(`expected exactly one ${JSON.stringify(line)}`);
  return text.replace(line, "");
}

function plantedIn(yaml: string, job: string, anchor: string, planted: string): string {
  const start = yaml.indexOf(`\n  ${job}:\n`);
  const at = yaml.indexOf(anchor, start);
  if (start < 0 || at < 0) throw new Error(`no ${JSON.stringify(anchor)} in job ${job}`);
  return `${yaml.slice(0, at)}${planted}${yaml.slice(at + anchor.length)}`;
}

const STEPS = "    steps:\n";
const FLY_BUILD_ARG = '--build-arg "SUMDOOR_BUILD_SHA';
const TEST_STEP = "      - name: test\n";

describe("the pinned day", () => {
  test("[control:T31-PINNED-DAY] .env.example, check.yml and production.yml's gates job pin SEEDED_TODAY, the last seeded day", () => {
    expect(SEEDED_TODAY).toBe("2026-10-31");
    expect(verifyPinnedDay(REAL)).toEqual({ ok: true, day: "2026-10-31" });
  });

  test("refuses a SEEDED_TODAY that moved without the three pins", () => {
    expect(verifyPinnedDay({ ...REAL, seededToday: "2026-11-30" })).toEqual({
      ok: false,
      violations: [
        '.env.example sets SUMDOOR_TODAY to "2026-10-31", not SEEDED_TODAY 2026-11-30',
        'check.yml env sets SUMDOOR_TODAY to "2026-10-31", not SEEDED_TODAY 2026-11-30',
        'production.yml gates job sets SUMDOOR_TODAY to "2026-10-31", not SEEDED_TODAY 2026-11-30',
      ],
    });
  });

  test("refuses each source that dropped its pin", () => {
    expect(
      verifyPinnedDay({
        ...REAL,
        envExample: without(REAL.envExample, PIN_LINE),
        checkYaml: without(REAL.checkYaml, CHECK_PIN),
        productionYaml: without(REAL.productionYaml, GATES_PIN),
      }),
    ).toEqual({
      ok: false,
      violations: [
        `.env.example does not set SUMDOOR_TODAY to SEEDED_TODAY ${SEEDED_TODAY}`,
        `check.yml env does not set SUMDOOR_TODAY to SEEDED_TODAY ${SEEDED_TODAY}`,
        `production.yml gates job does not set SUMDOOR_TODAY to SEEDED_TODAY ${SEEDED_TODAY}`,
      ],
    });
  });

  test("[control:T31-HOSTED-UNPINNED] refuses a pin that reaches a production job other than gates", () => {
    const deployJob = "  deploy-api:\n";
    expect(REAL.productionYaml).toContain(deployJob);
    expect(
      verifyPinnedDay({
        ...REAL,
        productionYaml: REAL.productionYaml.replace(
          deployJob,
          `${deployJob}    env:\n      SUMDOOR_TODAY: "${SEEDED_TODAY}"\n`,
        ),
      }),
    ).toEqual({
      ok: false,
      violations: ["production.yml job deploy-api must not set SUMDOOR_TODAY"],
    });
    expect(
      verifyPinnedDay({
        ...REAL,
        productionYaml: REAL.productionYaml.replace("\nenv:\n", `\nenv:\n${CHECK_PIN}`),
      }),
    ).toEqual({
      ok: false,
      violations: ["production.yml env must not set SUMDOOR_TODAY for every job"],
    });
  });

  test.each([
    {
      pin: "a line for $GITHUB_ENV in migrate",
      sources: {
        productionYaml: plantedIn(
          REAL.productionYaml,
          "migrate",
          STEPS,
          `${STEPS}      - run: echo "SUMDOOR_TODAY=2026-10-31" >> "$GITHUB_ENV"\n`,
        ),
      },
      violation: "production.yml job migrate must not set SUMDOOR_TODAY",
    },
    {
      pin: "flyctl deploy --env in deploy-api",
      sources: {
        productionYaml: plantedIn(
          REAL.productionYaml,
          "deploy-api",
          FLY_BUILD_ARG,
          `--env SUMDOOR_TODAY=2026-10-31 ${FLY_BUILD_ARG}`,
        ),
      },
      violation: "production.yml job deploy-api must not set SUMDOOR_TODAY",
    },
    {
      pin: "flyctl secrets set in deploy-api",
      sources: {
        productionYaml: plantedIn(
          REAL.productionYaml,
          "deploy-api",
          STEPS,
          `${STEPS}      - run: flyctl secrets set SUMDOOR_TODAY=2026-10-31 -a sumdoor-api\n`,
        ),
      },
      violation: "production.yml job deploy-api must not set SUMDOOR_TODAY",
    },
    {
      pin: "another day on the test step of gates",
      sources: {
        productionYaml: plantedIn(
          REAL.productionYaml,
          "gates",
          TEST_STEP,
          `${TEST_STEP}        env:\n          SUMDOOR_TODAY: "2026-11-30"\n`,
        ),
      },
      violation: "production.yml job gates must not set SUMDOOR_TODAY outside its env",
    },
    {
      pin: "another day on the db-test job of check.yml",
      sources: {
        checkYaml: plantedIn(
          REAL.checkYaml,
          "db-test",
          STEPS,
          `    env:\n      SUMDOOR_TODAY: "2026-11-30"\n${STEPS}`,
        ),
      },
      violation: "check.yml job db-test must not set SUMDOOR_TODAY",
    },
  ])("[control:T31-PIN-PLANTED] refuses $pin", ({ sources, violation }) => {
    expect(verifyPinnedDay({ ...REAL, ...sources })).toEqual({
      ok: false,
      violations: [violation],
    });
  });

  test.each([
    ["check.yml", { checkYaml: "jobs: [\n" }],
    ["production.yml", { productionYaml: "jobs: [\n" }],
  ])("names %s when it is not valid YAML", (file, sources) => {
    expect(verifyPinnedDay({ ...REAL, ...sources })).toEqual({
      ok: false,
      violations: [`${file} is not valid YAML`],
    });
  });
});
