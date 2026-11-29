import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { z } from "zod";
import {
  diffManagedAuth,
  EXPECTED_SITE_URL,
  loadDesiredHostedAuth,
  MANAGED_AUTH_KEYS,
} from "./hosted-auth";
import { parsePushArgs, runPushHostedAuth } from "./push-hosted-auth";

const RecordSchema = z.record(z.string(), z.unknown());

const REPO_ROOT = resolve(import.meta.dir, "../..");
const PUSH_SCRIPT = join(import.meta.dir, "push-hosted-auth.ts");
const FIXTURES_DIR = join(import.meta.dir, "fixtures");
const AUTH_FIXTURE = RecordSchema.parse(
  JSON.parse(readFileSync(join(FIXTURES_DIR, "hosted-auth-remote.json"), "utf8")),
);
const POSTGREST_FIXTURE = RecordSchema.parse(
  JSON.parse(readFileSync(join(FIXTURES_DIR, "postgrest.json"), "utf8")),
);

const PLANTED_SECRETS = [
  "PLANTED_SECRET_GOOGLE_DO_NOT_PRINT",
  "PLANTED_SECRET_APPLE_DO_NOT_PRINT",
  "PLANTED_SECRET_JWT_DO_NOT_PRINT",
  "PLANTED_SECRET_SMTP_DO_NOT_PRINT",
  "sbp_fixture_token_do_not_print",
] as const;

interface RecordedRequest {
  readonly method: string;
  readonly path: string;
  readonly authorization: string | null;
  readonly body: unknown;
}

describe("tooling/auth/push-hosted-auth.ts", () => {
  let remoteAuth: Record<string, unknown>;
  let remotePostgrest: Record<string, unknown>;
  let requests: RecordedRequest[];
  let tamperAfterPatch: ((state: Record<string, unknown>) => void) | null;
  let forceStatus: number | null;
  let server: ReturnType<typeof Bun.serve>;
  let baseUrl: string;

  beforeEach(() => {
    remoteAuth = structuredClone(AUTH_FIXTURE);
    remotePostgrest = structuredClone(POSTGREST_FIXTURE);
    requests = [];
    tamperAfterPatch = null;
    forceStatus = null;
    server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(request) {
        const path = new URL(request.url).pathname;
        const body = request.method === "PATCH" ? await request.json() : null;
        requests.push({
          method: request.method,
          path,
          authorization: request.headers.get("authorization"),
          body,
        });
        if (forceStatus !== null) {
          return Response.json({ message: "forced failure" }, { status: forceStatus });
        }
        if (path.endsWith("/config/auth")) {
          if (request.method === "PATCH" && typeof body === "object" && body !== null) {
            Object.assign(remoteAuth, body);
            tamperAfterPatch?.(remoteAuth);
          }
          return Response.json(remoteAuth, { status: 200 });
        }
        if (path.endsWith("/postgrest")) {
          return Response.json(remotePostgrest, { status: 200 });
        }
        return Response.json({ message: "not found" }, { status: 404 });
      },
    });
    if (server.port === undefined) throw new Error("fake Management API listens on no port");
    baseUrl = `http://127.0.0.1:${server.port}`;
  });

  afterEach(async () => {
    await server.stop(true);
  });

  test("diffManagedAuth detects exact managed-key diffs and ignores unmanaged secret keys", () => {
    const loaded = loadDesiredHostedAuth(REPO_ROOT);
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;
    expect(
      diffManagedAuth(loaded.desired, {
        ...loaded.desired,
        smtp_pass: "PLANTED_SECRET_SMTP_DO_NOT_PRINT",
      }),
    ).toEqual([]);
    const diffs = diffManagedAuth(loaded.desired, {
      ...loaded.desired,
      mailer_otp_length: 8,
    });
    expect(diffs).toEqual([{ key: "mailer_otp_length", desired: 6, remote: 8 }]);
  });

  test("[control:V-hosted-auth] dry run prints managed-key diff only and never leaks any secret or token", async () => {
    const outcome = await runPushHostedAuth({
      ref: "nkloldnzhxtjtptpepnu",
      apply: false,
      accessToken: "sbp_fixture_token_do_not_print",
      repoRootDir: REPO_ROOT,
      apiBaseUrl: baseUrl,
    });

    expect(outcome.exitCode).toBe(0);
    expect(outcome.stderr).toBe("");
    expect(requests.map((r) => `${r.method} ${r.path}`)).toEqual([
      "GET /v1/projects/nkloldnzhxtjtptpepnu/config/auth",
      "GET /v1/projects/nkloldnzhxtjtptpepnu/postgrest",
    ]);
    expect(outcome.stdout).toContain("mailer_otp_length: 8 -> 6");
    expect(outcome.stdout).toContain("mailer_subjects_magic_link");
    expect(outcome.stdout).toContain("mailer_templates_magic_link_content");
    expect(outcome.stdout).toContain("postgrest.db_schema: ok (graphql_public)");
    for (const secret of PLANTED_SECRETS) {
      expect(outcome.stdout).not.toContain(secret);
      expect(outcome.stderr).not.toContain(secret);
    }
  });

  test("--apply PATCHes only the changed managed keys, verifies byte read-back, and is idempotent", async () => {
    const first = await runPushHostedAuth({
      ref: "nkloldnzhxtjtptpepnu",
      apply: true,
      accessToken: "sbp_fixture_token_do_not_print",
      repoRootDir: REPO_ROOT,
      apiBaseUrl: baseUrl,
    });

    expect(first.exitCode).toBe(0);
    expect(first.stderr).toBe("");
    const patchCalls = requests.filter((r) => r.method === "PATCH");
    expect(patchCalls).toHaveLength(1);
    const patchBody = RecordSchema.parse(patchCalls[0]?.body);
    const patchKeys = Object.keys(patchBody).sort();
    expect(patchKeys).toEqual([
      "mailer_otp_length",
      "mailer_subjects_email_change",
      "mailer_subjects_magic_link",
      "mailer_subjects_reauthentication",
      "mailer_templates_email_change_content",
      "mailer_templates_magic_link_content",
      "mailer_templates_reauthentication_content",
    ]);
    const loaded = loadDesiredHostedAuth(REPO_ROOT);
    expect(loaded.ok).toBe(true);
    if (loaded.ok) {
      for (const key of MANAGED_AUTH_KEYS) {
        expect(remoteAuth[key]).toBe(loaded.desired[key]);
      }
    }

    requests = [];
    const second = await runPushHostedAuth({
      ref: "nkloldnzhxtjtptpepnu",
      apply: true,
      accessToken: "sbp_fixture_token_do_not_print",
      repoRootDir: REPO_ROOT,
      apiBaseUrl: baseUrl,
    });
    expect(second.exitCode).toBe(0);
    expect(requests.filter((r) => r.method === "PATCH")).toHaveLength(0);
  });

  test("byte read-back exits 1 on a planted 1-byte template difference", async () => {
    tamperAfterPatch = (state) => {
      const html = String(state.mailer_templates_magic_link_content ?? "");
      state.mailer_templates_magic_link_content = `${html} `;
    };
    const outcome = await runPushHostedAuth({
      ref: "nkloldnzhxtjtptpepnu",
      apply: true,
      accessToken: "sbp_fixture_token_do_not_print",
      repoRootDir: REPO_ROOT,
      apiBaseUrl: baseUrl,
    });
    expect(outcome.exitCode).toBe(1);
    expect(outcome.stderr).toContain("mailer_templates_magic_link_content");
  });

  test("--apply against a wrong site_url exits 2 with nothing written", async () => {
    remoteAuth.site_url = "https://app.nech.localhost";
    const outcome = await runPushHostedAuth({
      ref: "nkloldnzhxtjtptpepnu",
      apply: true,
      accessToken: "sbp_fixture_token_do_not_print",
      repoRootDir: REPO_ROOT,
      apiBaseUrl: baseUrl,
    });
    expect(outcome.exitCode).toBe(2);
    expect(outcome.stderr).toContain("https://app.nech.localhost");
    expect(outcome.stderr).toContain(EXPECTED_SITE_URL);
    expect(requests.filter((r) => r.method === "PATCH")).toHaveLength(0);
  });

  test("read-back exits 1 when PostgREST exposes public instead of graphql_public only", async () => {
    remotePostgrest.db_schema = "public, graphql_public";
    const outcome = await runPushHostedAuth({
      ref: "nkloldnzhxtjtptpepnu",
      apply: false,
      accessToken: "sbp_fixture_token_do_not_print",
      repoRootDir: REPO_ROOT,
      apiBaseUrl: baseUrl,
    });
    expect(outcome.exitCode).toBe(1);
    expect(outcome.stderr).toContain("db_schema");
  });

  test("Management API HTTP errors exit 3 without leaking the token", async () => {
    forceStatus = 502;
    const outcome = await runPushHostedAuth({
      ref: "nkloldnzhxtjtptpepnu",
      apply: false,
      accessToken: "sbp_fixture_token_do_not_print",
      repoRootDir: REPO_ROOT,
      apiBaseUrl: baseUrl,
    });
    expect(outcome.exitCode).toBe(3);
    expect(outcome.stderr).toContain("HTTP 502");
    expect(outcome.stderr).not.toContain("sbp_fixture_token_do_not_print");
  });

  test("parsePushArgs refuses missing ref, invalid ref, duplicate flags and unknown flags", () => {
    expect(parsePushArgs([]).ok).toBe(false);
    expect(parsePushArgs(["--ref", "../evil"]).ok).toBe(false);
    expect(parsePushArgs(["--ref", "nkloldnzhxtjtptpepnu", "--unknown"]).ok).toBe(false);
    expect(parsePushArgs(["--ref", "nkloldnzhxtjtptpepnu", "--apply", "--apply"]).ok).toBe(false);
    expect(parsePushArgs(["--ref", "nkloldnzhxtjtptpepnu"])).toEqual({
      ok: true,
      ref: "nkloldnzhxtjtptpepnu",
      apply: false,
    });
    expect(parsePushArgs(["--ref", "nkloldnzhxtjtptpepnu", "--apply"])).toEqual({
      ok: true,
      ref: "nkloldnzhxtjtptpepnu",
      apply: true,
    });
  });

  test("CLI exits 2 with nothing sent when SUPABASE_ACCESS_TOKEN is unset", async () => {
    const env = { ...process.env };
    delete env.SUPABASE_ACCESS_TOKEN;
    const child = Bun.spawn(
      ["bun", "--no-env-file", PUSH_SCRIPT, "--ref", "nkloldnzhxtjtptpepnu"],
      {
        env,
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    expect(exitCode).toBe(2);
    expect(stdout).toBe("");
    expect(stderr).toContain("SUPABASE_ACCESS_TOKEN");
  });
});
