import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import {
  assertDistinctTargets,
  buildVerifyFullDbUrl,
  collectSecrets,
  compareMigrationVersions,
  parseMigrationList,
  readRepoMigrationVersions,
  redactDbSecrets,
  syncRuntimeRolePasswords,
} from "./production-migrate";

const ROOT = resolve(import.meta.dir, "../..");

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

const asNeeds = (value: unknown): readonly string[] =>
  typeof value === "string"
    ? [value]
    : Array.isArray(value)
      ? value.filter((v): v is string => typeof v === "string")
      : [];

describe("[control:V-production-migrate] production-migrate helpers", () => {
  test("parses supabase migration list output including ANSI codes and rejects malformed or duplicate tables", () => {
    const sample = [
      "\u001b[32mConnecting to remote database...\u001b[0m",
      "   Local          | Remote         | Time (UTC)",
      "  ----------------|----------------|---------------------",
      "   20261009100000 | 20261009100000 | 2026-10-09 10:00:00",
      "   20261009100100 | 20261009100100 | 2026-10-09 10:01:00",
      "",
    ].join("\n");
    expect(parseMigrationList(sample)).toEqual({
      ok: true,
      local: ["20261009100000", "20261009100100"],
      remote: ["20261009100000", "20261009100100"],
    });

    const remoteOnly = [
      "Local | Remote | Time",
      "------|--------|-----",
      "20261009100000 | 20261009100000 | t",
      "               | 20261129174909 | t",
    ].join("\n");
    expect(parseMigrationList(remoteOnly)).toEqual({
      ok: true,
      local: ["20261009100000"],
      remote: ["20261009100000", "20261129174909"],
    });

    expect(parseMigrationList("no table here")).toEqual({
      ok: false,
      problem: "supabase migration list output contained no Local | Remote table",
    });

    const badVersion = ["Local | Remote | Time", "abc | 20261009100000 | t"].join("\n");
    expect(parseMigrationList(badVersion)).toEqual({
      ok: false,
      problem: 'unexpected local migration version "abc"',
    });

    const dupRemote = [
      "Local | Remote | Time",
      "20261009100000 | 20261009100000 | t",
      "               | 20261009100000 | t",
    ].join("\n");
    expect(parseMigrationList(dupRemote)).toEqual({
      ok: false,
      problem: "duplicate remote migration version 20261009100000",
    });

    const ciMarkdown = [
      "Local | Remote | Time (UTC)",
      "------|--------|-----------",
      "`20261009100000` | `20261009100000` | `2026-10-09 10:00:00`",
      "`20261009100100` | `` | `2026-10-09 10:01:00`",
    ].join("\n");
    expect(parseMigrationList(ciMarkdown)).toEqual({
      ok: true,
      local: ["20261009100000", "20261009100100"],
      remote: ["20261009100000"],
    });

    const pipedMarkdown = [
      "| Local | Remote | Time (UTC) |",
      "| :--- | :--- | :--- |",
      "| `20261009100000` | `20261009100000` | `2026-10-09 10:00:00` |",
      "| | `20261129174909` | `2026-11-29 17:49:09` |",
    ].join("\n");
    expect(parseMigrationList(pipedMarkdown)).toEqual({
      ok: true,
      local: ["20261009100000"],
      remote: ["20261009100000", "20261129174909"],
    });

    const badBacktick = ["Local | Remote | Time", "`20261009100000 | `20261009100000` | t"].join(
      "\n",
    );
    expect(parseMigrationList(badBacktick)).toEqual({
      ok: false,
      problem: 'unexpected local migration version "`20261009100000"',
    });

    const cliV3Json = JSON.stringify({
      migrations: [
        { local: "20261009100000", remote: "20261009100000", time: "2026-10-09 10:00:00" },
        { local: "", remote: "20261129174909", time: "2026-11-29 17:49:09" },
      ],
      message: "Migrations listed",
    });
    expect(parseMigrationList(cliV3Json)).toEqual({
      ok: true,
      local: ["20261009100000"],
      remote: ["20261009100000", "20261129174909"],
    });

    expect(parseMigrationList('{"migrations": "invalid"}')).toEqual({
      ok: false,
      problem: "supabase migration list JSON contained no migrations array",
    });
    expect(parseMigrationList('{"migrations": [{"local": "bad", "remote": ""}]}')).toEqual({
      ok: false,
      problem: 'unexpected local migration version "bad"',
    });
  });

  test("compareMigrationVersions succeeds only on exact match and flags missing, remote-only, local mismatch, and empty repo", () => {
    expect(
      compareMigrationVersions(["20261009100000", "20261009100100"], {
        local: ["20261009100000", "20261009100100"],
        remote: ["20261009100000", "20261009100100"],
      }),
    ).toEqual({ ok: true, count: 2 });

    expect(
      compareMigrationVersions(["20261009100000", "20261009100100"], {
        local: ["20261009100000", "20261009100100"],
        remote: ["20261009100000", "20261129174909"],
      }),
    ).toEqual({
      ok: false,
      missingRemote: ["20261009100100"],
      remoteOnly: ["20261129174909"],
      localMismatch: [],
    });

    expect(
      compareMigrationVersions([], {
        local: [],
        remote: [],
      }),
    ).toEqual({
      ok: false,
      missingRemote: [],
      remoteOnly: [],
      localMismatch: [],
    });
  });

  test("buildVerifyFullDbUrl enforces verify-full, strips sslrootcert for postgres.js, attaches it for CLI, and rejects non-postgres URLs", () => {
    const raw =
      "postgresql://postgres.ref:sec%40ret@aws-0-eu-west-2.pooler.supabase.com:5432/postgres?sslmode=require&ssl=require&sslrootcert=/old.crt";
    const forClient = new URL(buildVerifyFullDbUrl(raw));
    expect(forClient.searchParams.get("sslmode")).toBe("verify-full");
    expect(forClient.searchParams.has("ssl")).toBe(false);
    expect(forClient.searchParams.has("sslrootcert")).toBe(false);

    const forCli = new URL(buildVerifyFullDbUrl(raw, "/repo/ca.crt"));
    expect(forCli.searchParams.get("sslmode")).toBe("verify-full");
    expect(forCli.searchParams.get("sslrootcert")).toBe("/repo/ca.crt");

    expect(() => buildVerifyFullDbUrl("https://example.com")).toThrow(
      "Hosted DB URL must be a valid postgres:// or postgresql:// URL",
    );
  });

  test("assertDistinctTargets accepts staging and production pooler URLs with distinct project usernames and rejects identical targets", () => {
    const staging =
      "postgresql://postgres.stagingref:pw1@aws-0-eu-west-2.pooler.supabase.com:5432/postgres?sslmode=require";
    const prod =
      "postgresql://postgres.prodref:pw2@aws-0-eu-west-2.pooler.supabase.com:5432/postgres?sslmode=verify-full";
    expect(() => assertDistinctTargets(staging, prod)).not.toThrow();
    expect(() =>
      assertDistinctTargets(
        prod,
        "postgresql://POSTGRES.PRODREF:other@AWS-0-EU-WEST-2.POOLER.SUPABASE.COM/postgres",
      ),
    ).toThrow("SUPABASE_STAGING_DB_URL and SUPABASE_DB_URL must target distinct databases");
  });

  test("redactDbSecrets strips raw URLs, URL-encoded passwords, decoded passwords, and role passwords", () => {
    const url =
      "postgresql://postgres.ref:p%40ss%2Fword!@aws-0-eu-west-2.pooler.supabase.com:5432/postgres";
    const secrets = collectSecrets([url], ["api-super-secret", "jobs-super-secret"]);
    const raw = `failed on ${url} with decoded p@ss/word! and api-super-secret and jobs-super-secret`;
    const redacted = redactDbSecrets(raw, secrets);
    expect(redacted).not.toContain("p%40ss");
    expect(redacted).not.toContain("p@ss/word!");
    expect(redacted).not.toContain("api-super-secret");
    expect(redacted).not.toContain("jobs-super-secret");
    expect(redacted).toContain("[REDACTED]");
  });

  test("readRepoMigrationVersions reads actual repo migrations and refuses symlinks or non-SQL entries", () => {
    const versions = readRepoMigrationVersions(
      resolve(ROOT, "packages/supabase/supabase/migrations"),
    );
    expect(versions.length).toBeGreaterThanOrEqual(20);
    expect(versions[0]).toBe("20261009100000");

    const dir = mkdtempSync(join(tmpdir(), "sumdoor-mig-test-"));
    try {
      const target = join(dir, "real.txt");
      writeFileSync(target, "select 1;\n");
      const migDir = join(dir, "migrations");
      const linkPath = join(migDir, "20261130000000_link.sql");
      writeFileSync(join(dir, "dummy"), "");
      const subDir = mkdtempSync(join(tmpdir(), "sumdoor-mig-sub-"));
      try {
        symlinkSync(target, join(subDir, "20261130000000_link.sql"));
        expect(() => readRepoMigrationVersions(subDir)).toThrow("must be a regular file");
      } finally {
        rmSync(subDir, { recursive: true, force: true });
      }
      const badDir = mkdtempSync(join(tmpdir(), "sumdoor-mig-bad-"));
      try {
        writeFileSync(join(badDir, "README.md"), "not sql");
        expect(() => readRepoMigrationVersions(badDir)).toThrow(
          "unexpected file in migrations directory: README.md",
        );
      } finally {
        rmSync(badDir, { recursive: true, force: true });
      }
      const realMigDir = mkdtempSync(join(tmpdir(), "sumdoor-mig-real-"));
      const linkedRoot = join(dir, "migrations-symlink");
      try {
        writeFileSync(join(realMigDir, "20261130000000_ok.sql"), "select 1;\n");
        symlinkSync(realMigDir, linkedRoot);
        expect(() => readRepoMigrationVersions(linkedRoot)).toThrow(
          "migrations directory must be a real directory",
        );
      } finally {
        rmSync(realMigDir, { recursive: true, force: true });
      }
      expect(linkPath.endsWith(".sql")).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("syncRuntimeRolePasswords rejects empty passwords before opening a database connection", async () => {
    await expect(
      syncRuntimeRolePasswords({
        dbUrl: "postgresql://postgres:pw@127.0.0.1:5432/postgres",
        sumdoorApiPassword: "",
        sumdoorJobsPassword: "pw",
      }),
    ).rejects.toThrow(
      "SUMDOOR_API_DB_PASSWORD and SUMDOOR_JOBS_DB_PASSWORD must both be non-empty",
    );
  });
});

describe("[control:V-production-workflow] .github/workflows/production.yml contract", () => {
  const workflowText = readFileSync(resolve(ROOT, ".github/workflows/production.yml"), "utf8");
  const parsed: unknown = Bun.YAML.parse(workflowText);
  const workflow = isRecord(parsed) ? parsed : {};
  const jobs = isRecord(workflow.jobs) ? workflow.jobs : {};

  test("declares main push, migrate_pr dispatch, non-cancelling production concurrency, and ubuntu-latest jobs", () => {
    const on = isRecord(workflow.on) ? workflow.on : {};
    const push = isRecord(on.push) ? on.push : {};
    expect(push.branches).toEqual(["main"]);
    const dispatch = isRecord(on.workflow_dispatch) ? on.workflow_dispatch : {};
    const inputs = isRecord(dispatch.inputs) ? dispatch.inputs : {};
    expect(isRecord(inputs.migrate_pr)).toBe(true);

    const concurrency = isRecord(workflow.concurrency) ? workflow.concurrency : {};
    expect(concurrency.group).toBe("production");
    expect(concurrency["cancel-in-progress"]).toBe(false);

    const jobNames = Object.keys(jobs);
    expect(jobNames).toEqual([
      "changes",
      "gates",
      "migrate",
      "deploy-trigger",
      "deploy-api",
      "deploy-dashboard",
      "deploy-website",
      "deploy-docs",
      "probe",
    ]);
    for (const name of jobNames) {
      const job = jobs[name];
      expect(isRecord(job) ? job["runs-on"] : undefined).toBe("ubuntu-latest");
    }
  });

  test("enforces migrate -> deploy-trigger -> deploy-api -> Vercel -> probe DAG, Production environment, and skip-tolerant conditions", () => {
    const jobOf = (name: string) => (isRecord(jobs[name]) ? jobs[name] : {});
    expect(asNeeds(jobOf("gates").needs)).toEqual(["changes"]);
    expect(asNeeds(jobOf("migrate").needs)).toEqual(["changes", "gates"]);
    expect(asNeeds(jobOf("deploy-trigger").needs)).toEqual(["changes", "gates", "migrate"]);
    expect(asNeeds(jobOf("deploy-api").needs)).toEqual([
      "changes",
      "gates",
      "migrate",
      "deploy-trigger",
    ]);
    expect(asNeeds(jobOf("deploy-dashboard").needs)).toEqual([
      "changes",
      "gates",
      "migrate",
      "deploy-api",
    ]);
    for (const staticWebJob of ["deploy-website", "deploy-docs"]) {
      expect(asNeeds(jobOf(staticWebJob).needs)).toEqual(["changes", "gates"]);
    }
    expect(asNeeds(jobOf("probe").needs)).toEqual([
      "changes",
      "gates",
      "migrate",
      "deploy-trigger",
      "deploy-api",
      "deploy-dashboard",
      "deploy-website",
      "deploy-docs",
    ]);

    for (const privileged of [
      "migrate",
      "deploy-trigger",
      "deploy-api",
      "deploy-dashboard",
      "deploy-website",
      "deploy-docs",
    ]) {
      expect(jobOf(privileged).environment).toBe("Production");
      const cond = typeof jobOf(privileged).if === "string" ? jobOf(privileged).if : "";
      expect(cond).toContain("!failure()");
      expect(cond).toContain("!cancelled()");
    }
  });

  test("paths-filter lists production.yml on every target, ignores docs-only pushes, and isolates migrations from app deploys", () => {
    const changes = isRecord(jobs.changes) ? jobs.changes : {};
    const changesPerms = isRecord(changes.permissions) ? changes.permissions : {};
    expect(changesPerms.actions).toBe("read");
    const steps = Array.isArray(changes.steps) ? changes.steps.filter(isRecord) : [];
    const diffBaseStep = steps.find((s) => s.id === "diff_base");
    const diffBaseRun = typeof diffBaseStep?.run === "string" ? diffBaseStep.run : "";
    expect(diffBaseRun).toContain(
      "actions/workflows/production.yml/runs?branch=main&event=push&status=success",
    );
    expect(diffBaseRun).toContain("git merge-base --is-ancestor");
    expect(diffBaseRun).toContain(
      "git log --diff-filter=A --format='%P' -n 1 -- .github/workflows/production.yml",
    );
    const filterStep = steps.find(
      (s) => typeof s.uses === "string" && s.uses.startsWith("dorny/paths-filter@"),
    );
    const withBlock = filterStep && isRecord(filterStep.with) ? filterStep.with : {};
    expect(withBlock.base).toBe(["$", "{{ steps.diff_base.outputs.base_sha }}"].join(""));
    const filtersYaml = typeof withBlock.filters === "string" ? withBlock.filters : "";
    const parsedFilters: unknown = Bun.YAML.parse(filtersYaml);
    const filters = isRecord(parsedFilters) ? parsedFilters : {};

    for (const key of ["migrations", "trigger", "api", "dashboard", "website", "docs"]) {
      const patterns = Array.isArray(filters[key])
        ? filters[key].filter((p): p is string => typeof p === "string")
        : [];
      expect(patterns).toContain(".github/workflows/production.yml");
      expect(patterns.some((p) => p.startsWith("!"))).toBe(false);
    }

    const matchKey = (key: string, filePath: string): boolean => {
      const patterns = Array.isArray(filters[key])
        ? filters[key].filter((p): p is string => typeof p === "string")
        : [];
      return patterns.some((pattern) => {
        if (pattern === "packages/!(supabase)/**") {
          return filePath.startsWith("packages/") && !filePath.startsWith("packages/supabase/");
        }
        return new Bun.Glob(pattern).match(filePath);
      });
    };

    for (const docFile of ["docs/RUNBOOK.md", "docs/product/blocks/B04.md", "AGENTS.md"]) {
      for (const key of ["migrations", "trigger", "api", "dashboard", "website", "docs"]) {
        expect(matchKey(key, docFile)).toBe(false);
      }
    }

    const migFile = "packages/supabase/supabase/migrations/20261130000000_example.sql";
    expect(matchKey("migrations", migFile)).toBe(true);
    for (const appKey of ["trigger", "api", "dashboard", "website", "docs"]) {
      expect(matchKey(appKey, migFile)).toBe(false);
    }

    expect(matchKey("api", "apps/api/src/routes/health.ts")).toBe(true);
    expect(matchKey("trigger", "apps/api/src/routes/health.ts")).toBe(false);
    expect(matchKey("dashboard", "packages/supabase/src/clients/server.ts")).toBe(true);
    const ownerMarket = "packages/supabase/supabase/seed/owner-market.json";
    expect(matchKey("dashboard", ownerMarket)).toBe(true);
    expect(matchKey("website", ownerMarket)).toBe(true);
    expect(matchKey("migrations", ownerMarket)).toBe(false);
    expect(matchKey("trigger", "apps/jobs/src/tasks/fx/daily.ts")).toBe(true);
    expect(matchKey("trigger", "apps/api/src/services/fx/jobs/daily.ts")).toBe(true);
  });

  test("migrate re-pins bun after supabase/setup-cli, gates prepares its stack with setup-supabase and ends with supabase test db, Vercel jobs clean .vercel always(), and fly tomls have no release_command", () => {
    const stepsOf = (jobName: string) => {
      const job = isRecord(jobs[jobName]) ? jobs[jobName] : {};
      return Array.isArray(job.steps) ? job.steps.filter(isRecord) : [];
    };
    const steps = stepsOf("migrate");
    const setupCli = steps.findIndex(
      (s) => typeof s.uses === "string" && s.uses.startsWith("supabase/setup-cli@"),
    );
    const setupBunAfter = steps.findIndex(
      (s, idx) =>
        idx > setupCli &&
        typeof s.uses === "string" &&
        s.uses.startsWith("oven-sh/setup-bun@") &&
        isRecord(s.with) &&
        s.with["bun-version-file"] === "package.json",
    );
    expect(setupCli).toBeGreaterThan(-1);
    expect(setupBunAfter).toBeGreaterThan(setupCli);

    const gatesSteps = stepsOf("gates");
    expect(gatesSteps.map((s) => s.uses)).toContain("./.github/actions/setup-supabase");
    expect(gatesSteps.at(-1)?.name).toBe("supabase test db");

    for (const webJob of ["deploy-dashboard", "deploy-website", "deploy-docs"]) {
      const job = isRecord(jobs[webJob]) ? jobs[webJob] : {};
      const steps = Array.isArray(job.steps) ? job.steps.filter(isRecord) : [];
      const last = steps[steps.length - 1];
      expect(last?.name).toBe("clean vercel state");
      expect(String(last?.if ?? "")).toContain("always()");
      expect(String(last?.run ?? "")).toContain("rm -rf .vercel");
    }

    for (const tomlPath of ["apps/api/fly.toml", "apps/api/fly.preview.toml"]) {
      const toml = readFileSync(resolve(ROOT, tomlPath), "utf8");
      expect(toml).not.toContain("release_command");
    }

    const migrateJob = isRecord(jobs.migrate) ? jobs.migrate : {};
    const migrateSteps = Array.isArray(migrateJob.steps) ? migrateJob.steps.filter(isRecord) : [];
    const overlayStep = migrateSteps.find(
      (s) => s.name === "overlay migrations from verified PR head",
    );
    const overlayRun = typeof overlayStep?.run === "string" ? overlayStep.run : "";
    expect(overlayRun).toContain(
      "[ -L packages/supabase/supabase/migrations ] || [ ! -d packages/supabase/supabase/migrations ]",
    );
    expect(overlayRun).toContain("pr_base=$(jq -r '.base.ref // \"\"'");
    expect(overlayRun).toContain('[ "$pr_base" != "main" ]');
  });
});
