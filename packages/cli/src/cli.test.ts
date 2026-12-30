import { afterEach, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import {
  browserOpenCommand,
  discoverAuthorizationServer,
  ensureValidBearerToken,
  type FetchLike,
  runLoopbackLogin,
} from "./auth";
import { CLI_VERSION, runCli } from "./cli";
import { CLI_COMMANDS, renderCommandsSnapshot } from "./commands";
import { parseCliConfig, readCliConfig, writeCliConfig } from "./config";
import { cliErrorFromApiFailure, EXIT_CODES } from "./errors";
import { type CliCommandEvent, requestRestDoor } from "./http";
import { formatOutput } from "./output";
import { deriveCodeChallenge } from "./pkce";

const PACKAGE_ROOT = resolve(import.meta.dir, "..");
const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  }
});

describe("@sumdoor/cli commands, exit codes, config, and loopback auth (B05/S5, ADR 0006 D7–D8)", () => {
  test("committed commands.json matches CLI_COMMANDS snapshot", () => {
    const committed: unknown = JSON.parse(
      readFileSync(join(PACKAGE_ROOT, "src/__snapshots__/commands.json"), "utf8"),
    );
    const expected: unknown = JSON.parse(renderCommandsSnapshot(CLI_COMMANDS));
    expect(committed).toEqual(expected);
  });

  test("sumdoor auth token --token-stdin stores API key at mode 0600 and profile get/options work across output modes", async () => {
    const dir = makeTempDir("sumdoor-cli-token-");
    const configPath = join(dir, "config.json");
    const out: string[] = [];
    const err: string[] = [];
    const events: CliCommandEvent[] = [];

    const storeCode = await runCli(
      [
        "node",
        "sumdoor",
        "--json",
        "--api-url",
        "https://api.sumdoor.test",
        "auth",
        "token",
        "--token-stdin",
      ],
      {
        env: { SUMDOOR_CONFIG_PATH: configPath },
        readStdin: async () => "sumdoor_pat_testKey1234567890\n",
        stdout: (text) => out.push(text),
        stderr: (text) => err.push(text),
        onCommandEvent: (ev) => events.push(ev),
      },
    );
    expect(storeCode).toBe(EXIT_CODES.OK);
    expect(err).toEqual([]);
    expect(events[0]).toMatchObject({ event: "CLI Command", command: "auth token", exitCode: 0 });
    expect(statSync(configPath).mode & 0o777).toBe(0o600);
    expect(JSON.parse(out.join(""))).toMatchObject({
      profile: "default",
      authKind: "api_key",
      stored: true,
    });

    const mockFetch: FetchLike = async (input, init) => {
      const url = String(input);
      const headers = new Headers(init?.headers);
      expect(headers.get("authorization")).toBe("Bearer sumdoor_pat_testKey1234567890");
      expect(headers.get("sumdoor-door")).toBe("cli");
      if (url === "https://api.sumdoor.test/v1/profile") {
        return new Response(
          JSON.stringify({
            id: "00000000-0000-4000-8000-000000000001",
            email: "owner@sumdoor.test",
            fullName: "Alex",
            space: { id: "00000000-0000-4000-8000-000000000011", baseCurrency: "GBP" },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url === "https://api.sumdoor.test/v1/profile/options") {
        return new Response(
          JSON.stringify({
            countries: [{ code: "GB", currencyDefault: null }],
            currencies: [{ code: "GBP", exponent: 2 }],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({ error: "Not found", code: "NOT_FOUND" }), {
        status: 404,
      });
    };

    const jsonOut: string[] = [];
    const getCode = await runCli(["node", "sumdoor", "profile", "get", "--json"], {
      env: { SUMDOOR_CONFIG_PATH: configPath },
      fetch: mockFetch,
      stdout: (text) => jsonOut.push(text),
      onCommandEvent: (ev) => events.push(ev),
    });
    expect(getCode).toBe(EXIT_CODES.OK);
    expect(JSON.parse(jsonOut.join(""))).toMatchObject({
      email: "owner@sumdoor.test",
      space: { baseCurrency: "GBP" },
    });
    expect(events[1]).toMatchObject({ event: "CLI Command", command: "profile get", exitCode: 0 });

    const tableOut: string[] = [];
    const tableCode = await runCli(["node", "sumdoor", "profile", "get", "--table"], {
      env: { SUMDOOR_CONFIG_PATH: configPath },
      isTTY: true,
      fetch: mockFetch,
      stdout: (text) => tableOut.push(text),
    });
    expect(tableCode).toBe(EXIT_CODES.OK);
    expect(tableOut.join("")).toStartWith("sumdoor\n");
    expect(tableOut.join("")).toContain("owner@sumdoor.test");

    const optOut: string[] = [];
    const optCode = await runCli(["node", "sumdoor", "profile", "options", "--agent"], {
      env: { SUMDOOR_CONFIG_PATH: configPath },
      isTTY: true,
      fetch: mockFetch,
      stdout: (text) => optOut.push(text),
    });
    expect(optCode).toBe(EXIT_CODES.OK);
    expect(optOut.join("").startsWith("sumdoor\n")).toBe(false);
    expect(JSON.parse(optOut.join(""))).toMatchObject({
      currencies: [{ code: "GBP", exponent: 2 }],
    });
  });

  test("maps API 400/401/403/412/500 responses and --dry-run/--yes to ADR 0006 D7 exit codes", async () => {
    const dir = makeTempDir("sumdoor-cli-exits-");
    const configPath = join(dir, "config.json");
    writeCliConfig(configPath, {
      activeProfile: "default",
      profiles: {
        default: {
          apiUrl: "https://api.sumdoor.test",
          authKind: "api_key",
          apiKey: "sumdoor_pat_exitTest",
        },
      },
    });

    const dryOut: string[] = [];
    let fetchCalls = 0;
    const dryCode = await runCli(
      ["node", "sumdoor", "--dry-run", "--json", "profile", "update", "--full-name", "Ada"],
      {
        env: { SUMDOOR_CONFIG_PATH: configPath },
        stdout: (text) => dryOut.push(text),
        fetch: async () => {
          fetchCalls += 1;
          return new Response("{}", { status: 200 });
        },
      },
    );
    expect(dryCode).toBe(EXIT_CODES.OK);
    expect(fetchCalls).toBe(0);
    expect(JSON.parse(dryOut.join(""))).toEqual({
      dryRun: true,
      method: "PATCH",
      path: "/v1/profile",
      body: { fullName: "Ada" },
    });

    const err400: string[] = [];
    const code400 = await runCli(["node", "sumdoor", "profile", "update", "--home-country", "ZZ"], {
      env: { SUMDOOR_CONFIG_PATH: configPath },
      stderr: (text) => err400.push(text),
      fetch: async () =>
        new Response(
          JSON.stringify({
            error: "Bad request",
            code: "BAD_REQUEST",
            reason: "homeCountry: unknown country",
            requestId: "req-400",
          }),
          { status: 400, headers: { "content-type": "application/json" } },
        ),
    });
    expect(code400).toBe(EXIT_CODES.USAGE);
    expect(err400.join("")).toContain("--home-country");
    expect(err400.join("")).toContain("req-400");

    const code403 = await runCli(["node", "sumdoor", "profile", "update", "--full-name", "Ada"], {
      env: { SUMDOOR_CONFIG_PATH: configPath },
      stderr: () => {},
      fetch: async () =>
        new Response(
          JSON.stringify({
            error: "Scope required",
            code: "SCOPE_REQUIRED",
            requiredScope: "profile.write",
            requestId: "req-403",
          }),
          { status: 403, headers: { "content-type": "application/json" } },
        ),
    });
    expect(code403).toBe(EXIT_CODES.AUTH);

    let confirmAttempt = 0;
    const confirmedFetch: FetchLike = async (_url, init) => {
      confirmAttempt += 1;
      const token = new Headers(init?.headers).get("sumdoor-confirm-token");
      if (token === null) {
        return new Response(
          JSON.stringify({
            error: "Confirmation required",
            code: "CONFIRM_REQUIRED",
            reason: "Deletes 3 items",
            requestId: "req-412",
          }),
          {
            status: 412,
            headers: {
              "content-type": "application/json",
              "sumdoor-confirm-token": "signed_confirm_tok",
            },
          },
        );
      }
      expect(token).toBe("signed_confirm_tok");
      return new Response(JSON.stringify({ deleted: 3 }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    };

    await expect(
      requestRestDoor({
        apiUrl: "https://api.sumdoor.test",
        method: "DELETE",
        path: "/items/1",
        token: "sumdoor_pat_x",
        confirmPrompt: async () => false,
        fetch: confirmedFetch,
      }),
    ).rejects.toMatchObject({ exitCode: EXIT_CODES.DECLINED });

    confirmAttempt = 0;
    const replayed = await requestRestDoor({
      apiUrl: "https://api.sumdoor.test",
      method: "DELETE",
      path: "/items/1",
      token: "sumdoor_pat_x",
      yes: true,
      fetch: confirmedFetch,
    });
    expect(replayed).toEqual({ deleted: 3 });
    expect(confirmAttempt).toBe(2);
  });

  describe("request bodies after path substitution", () => {
    async function run(args: readonly string[], { challenge = false, stdin = "" } = {}) {
      const configPath = join(makeTempDir("sumdoor-cli-body-"), "config.json");
      writeCliConfig(configPath, {
        activeProfile: "default",
        profiles: {
          default: { apiUrl: "https://api.sumdoor.test", authKind: "api_key", apiKey: "the-key" },
        },
      });
      const sent: unknown[] = [];
      const stdout: string[] = [];
      const stderr: string[] = [];
      const exitCode = await runCli(["node", "sumdoor", ...args], {
        env: { SUMDOOR_CONFIG_PATH: configPath },
        isTTY: false,
        readStdin: async () => stdin,
        stdout: (text) => stdout.push(text),
        stderr: (text) => stderr.push(text),
        fetch: async (url, init) => {
          const token = new Headers(init?.headers).get("sumdoor-confirm-token");
          sent.push({ url: String(url), method: init?.method, body: init?.body, token });
          if (String(url).endsWith("/rules/preview")) {
            expect(new Headers(init?.headers).get("authorization")).toBe("Bearer the-key");
            return Response.json({ affectedCount: 212 });
          }
          if (challenge && token === null) {
            return Response.json(
              { code: "CONFIRM_REQUIRED", reason: "Confirm this change" },
              { status: 412, headers: { "sumdoor-confirm-token": "the-token" } },
            );
          }
          return Response.json({});
        },
      });
      return { exitCode, sent, stdout: stdout.join(""), stderr: stderr.join("") };
    }

    test("notification flags preserve arrays, nested preferences and a null reset", async () => {
      const ids = ["00000000-0000-4000-8b16-000000000301"];
      const cells = [{ type: "export_completed", channel: "email", enabled: null }];
      const preferences = { quiet_hours: false };
      const mark = await run(["notifications", "mark-read", "--activity-ids", JSON.stringify(ids)]);
      expect(mark.sent).toMatchObject([
        {
          method: "POST",
          url: "https://api.sumdoor.test/v1/notifications/mark-read",
          body: JSON.stringify({ activityIds: ids }),
        },
      ]);
      const settings = await run([
        "notifications",
        "settings-update",
        "--cells",
        JSON.stringify(cells),
        "--preferences",
        JSON.stringify(preferences),
      ]);
      expect(settings.sent).toMatchObject([
        {
          method: "PATCH",
          url: "https://api.sumdoor.test/v1/notifications/settings",
          body: JSON.stringify({ cells, preferences }),
        },
      ]);
      expect((await run(["notifications", "mark-read", "--activity-ids", "["])).exitCode).toBe(
        EXIT_CODES.USAGE,
      );
    });

    test.each(["fixed-vs-variable", "savings-rate", "fees-and-interest"])(
      "reports %s sends the inclusive period and basis",
      async (command) => {
        const result = await run([
          "reports",
          command,
          "--period",
          "custom",
          "--from",
          "2026-03-05",
          "--to",
          "2026-03-19",
          "--basis",
          "cash",
          "--json",
        ]);
        expect(result.exitCode).toBe(EXIT_CODES.OK);
        expect(result.sent).toEqual([
          {
            url: `https://api.sumdoor.test/v1/reports/${command}?period=custom&from=2026-03-05&to=2026-03-19&basis=cash`,
            method: "GET",
            body: undefined,
            token: null,
          },
        ]);
      },
    );

    test("Rules dry runs send a draft only for preview and keep it out of the URL", async () => {
      const stdin = JSON.stringify({ draft: { name: "Fare" } });
      const preview = await run(["rules", "preview", "--stdin", "--dry-run", "--json"], { stdin });
      expect(preview.exitCode).toBe(EXIT_CODES.OK);
      expect(preview.sent).toEqual([
        {
          url: "https://api.sumdoor.test/v1/rules/preview",
          method: "POST",
          body: stdin,
          token: null,
        },
      ]);
      expect(JSON.parse(preview.stdout)).toEqual({ affectedCount: 212 });
      const apply = await run(["rules", "apply-rule", "--stdin", "--dry-run", "--json"], { stdin });
      expect(apply.exitCode).toBe(EXIT_CODES.OK);
      expect(apply.sent).toEqual([]);
    });
    test.each([
      ["activities", "activities"],
      ["import", "imports"],
    ])("%s undo previews an empty JSON object without replaying the token", async (group, path) => {
      const args = [group, "undo", "--id", "a/b", "--dry-run", "--yes"];
      const { exitCode, sent, stdout } = await run(args, { challenge: true });
      const url = `https://api.sumdoor.test/v1/${path}/a%2Fb/undo`;
      expect(exitCode).toBe(EXIT_CODES.OK);
      expect(sent).toEqual([{ url, method: "POST", body: "{}", token: null }]);
      expect(JSON.parse(stdout)).toMatchObject({
        dryRun: true,
        body: {},
        effect: "Confirm this change",
      });
    });

    test.each([
      {
        args: ["activities", "undo", "--id", "a"],
        request: {
          url: "https://api.sumdoor.test/v1/activities/a/undo",
          method: "POST",
          body: "{}",
        },
      },
      {
        args: ["rules", "delete", "--id", "r"],
        request: { url: "https://api.sumdoor.test/v1/rules/r", method: "DELETE", body: undefined },
      },
      {
        args: ["categories", "delete", "--id", "c"],
        request: {
          url: "https://api.sumdoor.test/v1/categories/c",
          method: "DELETE",
          body: undefined,
        },
      },
    ])(
      "%j requires confirmation and replays the same request with --yes",
      async ({ args, request }) => {
        const first = { ...request, token: null };
        const declined = await run(args, { challenge: true });
        expect(declined.exitCode).toBe(EXIT_CODES.DECLINED);
        expect(declined.sent).toEqual([first]);
        const approved = await run([...args, "--yes"], { challenge: true });
        expect(approved.exitCode).toBe(EXIT_CODES.OK);
        expect(approved.sent).toEqual([first, { ...request, token: "the-token" }]);
      },
    );

    test.each([
      { args: ["activities", "undo", "--yes"], error: "Provide --id" },
      { args: ["tx", "split", "--id", "t"], error: "Provide at least one field" },
      { args: ["categories", "delete", "--id", "c", "--confirm"], error: "unknown option" },
    ])("refuses %j before sending a request", async ({ args, error }) => {
      const { exitCode, sent, stderr } = await run(args);
      expect(exitCode).toBe(EXIT_CODES.USAGE);
      expect(sent).toEqual([]);
      expect(stderr).toContain(error);
    });

    test("[control:S4-CLI] repeated Category flags reach list, search and export", async () => {
      const flags = ["--category-id", "a", "--category-id", "b"];
      for (const args of [
        ["tx", "list"],
        ["tx", "search", "--query", "shop"],
      ]) {
        const result = await run([...args, ...flags]);
        expect(result.exitCode).toBe(EXIT_CODES.OK);
        expect(result.sent).toMatchObject([
          { method: "GET", url: expect.stringContaining("categoryId=a&categoryId=b") },
        ]);
      }
      const exported = await run(["export", "transactions", ...flags]);
      expect(exported.exitCode).toBe(EXIT_CODES.OK);
      expect(exported.sent).toMatchObject([
        { method: "POST", body: JSON.stringify({ filter: { categoryId: ["a", "b"] } }) },
      ]);
    });

    test("Transfer list flags use flat query parameters and mark-transfer sends the counterpart", async () => {
      const list = await run([
        "transfers",
        "list",
        "--account-id",
        "a",
        "--kind",
        "loan_payment",
        "--status",
        "confirmed",
        "--after-id",
        "b",
        "--json",
      ]);
      expect(list.exitCode).toBe(EXIT_CODES.OK);
      expect(list.sent).toMatchObject([
        {
          method: "GET",
          url: "https://api.sumdoor.test/v1/transfers?accountId=a&kind=loan_payment&status=confirmed&afterId=b",
        },
      ]);
      expect(JSON.parse(list.stdout)).toEqual({});
      const mark = await run(["tx", "mark-transfer", "--id", "out", "--counterpart-id", "in"]);
      expect(mark.sent).toMatchObject([
        {
          method: "POST",
          url: "https://api.sumdoor.test/v1/transactions/out/mark-transfer",
          body: JSON.stringify({ counterpartId: "in" }),
        },
      ]);
    });

    test("Transfer flags keep false on the URL and unlink sends an empty body", async () => {
      const list = await run(["tx", "list", "--transfer", "false"]);
      expect(list.sent).toMatchObject([
        { url: "https://api.sumdoor.test/v1/transactions?transfer=false", method: "GET" },
      ]);
      const unlink = await run(["transfers", "unlink", "--id", "pair"]);
      expect(unlink.sent).toMatchObject([
        { url: "https://api.sumdoor.test/v1/transfers/pair/unlink", method: "POST", body: "{}" },
      ]);
    });

    test("Inbox document flags select a page or original and delete replays the challenge", async () => {
      const base = "https://api.sumdoor.test/v1";
      const page = await run(["inbox", "list-documents", "--after", "cursor"]);
      expect(page.sent).toMatchObject([{ method: "GET", url: base + "/documents?after=cursor" }]);
      for (const [verb, suffix] of [
        ["get-document", ""],
        ["download-document", "/download"],
      ] as const) {
        const read = await run(["inbox", verb, "--id", "doc"]);
        expect(read.sent).toMatchObject([{ method: "GET", url: base + "/documents/doc" + suffix }]);
      }
      const del = await run(["inbox", "delete", "--id", "doc", "--yes"], { challenge: true });
      expect(del.sent).toEqual(
        [null, "the-token"].map((token) => ({
          method: "DELETE",
          url: base + "/inbox/doc",
          body: undefined,
          token,
        })),
      );
      expect((await run(["inbox", "delete"])).exitCode).toBe(EXIT_CODES.USAGE);
    });

    test("Inbox rotation needs no flags and the sender control preserves false", async () => {
      expect((await run(["inbox", "rotate-address"])).sent).toMatchObject([
        { url: "https://api.sumdoor.test/v1/inbox/rotate-address", method: "POST", body: "{}" },
      ]);
      const sent = await run([
        "inbox",
        "set-sender-block",
        "--sender-pattern",
        "@shop.test",
        "--blocked",
        "false",
      ]);
      expect(sent.sent).toMatchObject([
        { method: "PUT", body: JSON.stringify({ senderPattern: "@shop.test", blocked: false }) },
      ]);
    });

    test.each(["match", "unmatch", "decline-match"])(
      "[control:MATCH-CLI] %s sends the ID alone",
      async (verb) => {
        const args = ["inbox", verb, "--id", "doc"];
        const url = "https://api.sumdoor.test/v1/inbox/doc/" + verb;
        expect((await run(args)).sent).toEqual([{ url, method: "POST", body: "{}", token: null }]);
        if (verb === "decline-match")
          expect((await run([...args, "--reason", "different purchase"])).sent).toEqual([
            {
              url,
              method: "POST",
              body: JSON.stringify({ reason: "different purchase" }),
              token: null,
            },
          ]);
      },
    );

    test("import confirm accepts an empty object and preserves explicit fields", async () => {
      const args = ["import", "confirm", "--id", "batch"];
      const url = "https://api.sumdoor.test/v1/imports/batch/confirm";
      const empty = await run(args);
      expect(empty.exitCode).toBe(EXIT_CODES.OK);
      expect(empty.sent).toEqual([{ url, method: "POST", body: "{}", token: null }]);

      const mapping = { date: "Day", description: "Memo", amount: "Amount", currency: "Unit" };
      const signage = "outflow_negative";
      const explicit = await run([...args, "--stdin", "--signage", signage], {
        stdin: JSON.stringify({ mapping }),
      });
      expect(explicit.exitCode).toBe(EXIT_CODES.OK);
      expect(explicit.sent).toEqual([
        { url, method: "POST", body: JSON.stringify({ mapping, signage }), token: null },
      ]);
    });
  });

  describe("--dry-run on a command that asks for a Confirm token", () => {
    const EFFECT = "Deletes the Category “Tea”.";
    const answerWith =
      (status: number, body: unknown, headers: Record<string, string> = {}) =>
      () =>
        new Response(JSON.stringify(body), {
          status,
          headers: { "content-type": "application/json", ...headers },
        });

    async function dryRunDelete(answer: () => Response, ...flags: string[]) {
      const configPath = join(makeTempDir("sumdoor-cli-dry-confirm-"), "config.json");
      writeCliConfig(configPath, {
        activeProfile: "default",
        profiles: {
          default: { apiUrl: "https://api.sumdoor.test", authKind: "api_key", apiKey: "the-key" },
        },
      });
      const sent: { method: string; url: string; bearer: string | null; token: string | null }[] =
        [];
      const stdout: string[] = [];
      const stderr: string[] = [];
      const argv = ["--dry-run", "--json", ...flags, "categories", "delete", "--id", "the-id"];
      const exitCode = await runCli(["node", "sumdoor", ...argv], {
        env: { SUMDOOR_CONFIG_PATH: configPath },
        stdout: (text) => stdout.push(text),
        stderr: (text) => stderr.push(text),
        confirmPrompt: async () => {
          throw new Error("a dry run asked for a confirmation");
        },
        fetch: async (url, init) => {
          const headers = new Headers(init?.headers);
          sent.push({
            method: String(init?.method),
            url: String(url),
            bearer: headers.get("authorization"),
            token: headers.get("sumdoor-confirm-token"),
          });
          return answer();
        },
      });
      return { exitCode, sent, stdout: stdout.join(""), stderr: stderr.join("") };
    }

    const FIRST_CALL = {
      method: "DELETE",
      url: "https://api.sumdoor.test/v1/categories/the-id",
      bearer: "Bearer the-key",
      token: null,
    };

    test.each([[[]], [["--yes"]], [["--agent"]]])(
      "with the flags %j it sends the first call only and prints the effect",
      async (flags) => {
        const asked = answerWith(
          412,
          { error: "Confirmation required", code: "CONFIRM_REQUIRED", reason: EFFECT },
          { "sumdoor-confirm-token": "the-token" },
        );
        const ran = await dryRunDelete(asked, ...flags);
        expect(ran.sent).toEqual([FIRST_CALL]);
        expect([ran.exitCode, ran.stderr]).toEqual([EXIT_CODES.OK, ""]);
        expect(JSON.parse(ran.stdout)).toEqual({
          dryRun: true,
          method: "DELETE",
          path: "/v1/categories/the-id",
          effect: EFFECT,
        });
      },
    );

    test("it reports the refusal that the real command gets", async () => {
      const refused = answerWith(409, {
        error: "Conflict",
        code: "CONFLICT",
        reason: "category_in_use",
      });
      const ran = await dryRunDelete(refused);
      expect(ran.sent).toEqual([FIRST_CALL]);
      expect([ran.exitCode, ran.stdout]).toEqual([EXIT_CODES.ERROR, ""]);
      expect(ran.stderr).toContain("category_in_use");
    });

    test("it fails when the API made the change and asked for no token", async () => {
      const ran = await dryRunDelete(answerWith(200, { id: "the-id" }));
      expect([ran.exitCode, ran.stdout]).toEqual([EXIT_CODES.ERROR, ""]);
      expect(ran.stderr).toContain("The API made this change and asked for no confirmation");
    });
  });

  test("[control:B05-CLI-LOOPBACK] loopback login completes PKCE S256, refreshes expired tokens, and aborts without writing on wrong state or timeout", async () => {
    const dir = makeTempDir("sumdoor-cli-oauth-");
    const configPath = join(dir, "config.json");
    let registeredRedirect = "";
    let expectedChallenge = "";
    const issuedCode = "sumdoor_code_valid";

    const oauthFetch: FetchLike = async (input, init) => {
      const url = String(input);
      if (url.endsWith("/.well-known/oauth-authorization-server")) {
        return new Response(
          JSON.stringify({
            issuer: "https://api.sumdoor.test",
            authorization_endpoint: "https://app.sumdoor.test/oauth/authorize",
            token_endpoint: "https://api.sumdoor.test/oauth/token",
            registration_endpoint: "https://api.sumdoor.test/oauth/register",
            authorization_response_iss_parameter_supported: true,
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.endsWith("/oauth/register")) {
        const parsed: unknown = JSON.parse(String(init?.body));
        if (
          typeof parsed === "object" &&
          parsed !== null &&
          "redirect_uris" in parsed &&
          Array.isArray(parsed.redirect_uris) &&
          typeof parsed.redirect_uris[0] === "string"
        ) {
          registeredRedirect = parsed.redirect_uris[0];
        }
        return new Response(JSON.stringify({ client_id: "sumdoor_client_cli_1" }), {
          status: 201,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.endsWith("/oauth/token")) {
        const form = new URLSearchParams(String(init?.body));
        const grantType = form.get("grant_type");
        if (grantType === "authorization_code") {
          expect(form.get("code")).toBe(issuedCode);
          expect(form.get("redirect_uri")).toBe(registeredRedirect);
          expect(deriveCodeChallenge(form.get("code_verifier") ?? "")).toBe(expectedChallenge);
          return new Response(
            JSON.stringify({
              access_token: "sumdoor_at_initial",
              token_type: "Bearer",
              expires_in: 7200,
              refresh_token: "sumdoor_rt_initial",
              scope: "read",
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        if (grantType === "refresh_token") {
          expect(form.get("refresh_token")).toBe("sumdoor_rt_initial");
          return new Response(
            JSON.stringify({
              access_token: "sumdoor_at_rotated",
              token_type: "Bearer",
              expires_in: 7200,
              refresh_token: "sumdoor_rt_rotated",
              scope: "read",
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
      }
      if (url.endsWith("/v1/profile")) {
        expect(new Headers(init?.headers).get("authorization")).toBe("Bearer sumdoor_at_rotated");
        return new Response(JSON.stringify({ email: "refreshed@sumdoor.test" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response("not found", { status: 404 });
    };

    await expect(
      runLoopbackLogin({
        apiUrl: "https://api.sumdoor.test",
        configPath,
        profileName: "default",
        fetch: oauthFetch,
        openBrowser: async (authUrl) => {
          const parsed = new URL(authUrl);
          const cb = new URL(parsed.searchParams.get("redirect_uri") ?? "");
          cb.searchParams.set("code", issuedCode);
          cb.searchParams.set("state", "wrong-state-value");
          const res = await fetch(cb.toString());
          expect(res.status).toBe(400);
        },
      }),
    ).rejects.toMatchObject({ exitCode: EXIT_CODES.AUTH });
    expect(existsSync(configPath)).toBe(false);

    await expect(
      runLoopbackLogin({
        apiUrl: "https://api.sumdoor.test",
        configPath,
        profileName: "default",
        fetch: oauthFetch,
        openBrowser: async (authUrl) => {
          const parsed = new URL(authUrl);
          const cb = new URL(parsed.searchParams.get("redirect_uri") ?? "");
          cb.searchParams.set("error", "access_denied");
          cb.searchParams.set("error_description", "<script>alert(1)</script>");
          const res = await fetch(cb.toString());
          expect(res.status).toBe(400);
          const html = await res.text();
          expect(html).not.toContain("<script>");
          expect(html).toContain("&lt;script&gt;");
        },
      }),
    ).rejects.toMatchObject({ exitCode: EXIT_CODES.AUTH });
    expect(existsSync(configPath)).toBe(false);

    await expect(
      runLoopbackLogin({
        apiUrl: "https://api.sumdoor.test",
        configPath,
        profileName: "default",
        timeoutMs: 60,
        noBrowser: true,
        fetch: oauthFetch,
      }),
    ).rejects.toMatchObject({ exitCode: EXIT_CODES.AUTH });
    expect(existsSync(configPath)).toBe(false);

    const startMs = 1_700_000_000_000;
    const loginResult = await runLoopbackLogin({
      apiUrl: "https://api.sumdoor.test",
      configPath,
      profileName: "default",
      fetch: oauthFetch,
      now: () => startMs,
      openBrowser: async (authUrl) => {
        const parsed = new URL(authUrl);
        expectedChallenge = parsed.searchParams.get("code_challenge") ?? "";
        expect(parsed.searchParams.get("code_challenge_method")).toBe("S256");
        const cb = new URL(parsed.searchParams.get("redirect_uri") ?? "");
        cb.searchParams.set("code", issuedCode);
        cb.searchParams.set("state", parsed.searchParams.get("state") ?? "");
        cb.searchParams.set("iss", "https://api.sumdoor.test");
        const res = await fetch(cb.toString());
        expect(res.status).toBe(200);
      },
    });
    expect(loginResult.clientId).toBe("sumdoor_client_cli_1");
    expect(statSync(configPath).mode & 0o777).toBe(0o600);

    const out: string[] = [];
    const whoamiCode = await runCli(["node", "sumdoor", "auth", "whoami", "--json"], {
      env: { SUMDOOR_CONFIG_PATH: configPath },
      fetch: oauthFetch,
      now: () => startMs + 8_000 * 1000,
      stdout: (text) => out.push(text),
    });
    expect(whoamiCode).toBe(EXIT_CODES.OK);
    expect(JSON.parse(out.join(""))).toMatchObject({
      authKind: "oauth",
      user: { email: "refreshed@sumdoor.test" },
    });
    const updatedProfile = readCliConfig(configPath).profiles.default;
    expect(updatedProfile?.authKind === "oauth" ? updatedProfile.refreshToken : null).toBe(
      "sumdoor_rt_rotated",
    );

    const failErr: string[] = [];
    const failCode = await runCli(["node", "sumdoor", "profile", "get", "--json"], {
      env: { SUMDOOR_CONFIG_PATH: configPath },
      now: () => startMs + 20_000 * 1000,
      stderr: (text) => failErr.push(text),
      fetch: async () => new Response(JSON.stringify({ error: "invalid_grant" }), { status: 400 }),
    });
    expect(failCode).toBe(EXIT_CODES.AUTH);
    expect(failErr.join("")).toContain("sumdoor auth login");
  });

  test("rejects unsafe OAuth metadata URLs and avoids cmd.exe shell injection on win32", async () => {
    const fileUrlFetch: FetchLike = async () =>
      new Response(
        JSON.stringify({
          issuer: "https://api.sumdoor.test",
          authorization_endpoint: "file:///etc/passwd",
          token_endpoint: "https://api.sumdoor.test/oauth/token",
          registration_endpoint: "https://api.sumdoor.test/oauth/register",
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );

    await expect(
      discoverAuthorizationServer("https://api.sumdoor.test", fileUrlFetch),
    ).rejects.toMatchObject({ exitCode: EXIT_CODES.ERROR });

    const remoteHttpFetch: FetchLike = async () =>
      new Response(
        JSON.stringify({
          issuer: "https://api.sumdoor.test",
          authorization_endpoint: "http://evil.example/authorize",
          token_endpoint: "https://api.sumdoor.test/oauth/token",
          registration_endpoint: "https://api.sumdoor.test/oauth/register",
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );

    await expect(
      discoverAuthorizationServer("https://api.sumdoor.test", remoteHttpFetch),
    ).rejects.toMatchObject({ exitCode: EXIT_CODES.ERROR });

    const winCmd = browserOpenCommand(
      "win32",
      'https://app.sumdoor.test/oauth/authorize?client_id=1&state="2 3"',
    );
    expect(winCmd.command).not.toBe("cmd");
    expect(winCmd.command).toBe("rundll32.exe");
    expect(winCmd.args).toEqual([
      "url.dll,FileProtocolHandler",
      "https://app.sumdoor.test/oauth/authorize?client_id=1&state=%222%203%22",
    ]);
  });

  test("rejects mismatched or missing RFC 9207 iss parameter on loopback callback", async () => {
    const dir = makeTempDir("sumdoor-cli-iss-");
    const configPath = join(dir, "config.json");
    const issFetch: FetchLike = async (input) => {
      const url = String(input);
      if (url.endsWith("/.well-known/oauth-authorization-server")) {
        return new Response(
          JSON.stringify({
            issuer: "https://api.sumdoor.test",
            authorization_endpoint: "https://app.sumdoor.test/oauth/authorize",
            token_endpoint: "https://api.sumdoor.test/oauth/token",
            registration_endpoint: "https://api.sumdoor.test/oauth/register",
            authorization_response_iss_parameter_supported: true,
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.endsWith("/oauth/register")) {
        return new Response(JSON.stringify({ client_id: "sumdoor_client_iss" }), {
          status: 201,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(
        JSON.stringify({
          access_token: "sumdoor_at_should_not_store",
          token_type: "Bearer",
          expires_in: 3600,
          refresh_token: "sumdoor_rt_should_not_store",
          scope: "read",
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    };

    await expect(
      runLoopbackLogin({
        apiUrl: "https://api.sumdoor.test",
        configPath,
        profileName: "default",
        fetch: issFetch,
        openBrowser: async (authUrl) => {
          const parsed = new URL(authUrl);
          const cb = new URL(parsed.searchParams.get("redirect_uri") ?? "");
          cb.searchParams.set("code", "sumdoor_code_1");
          cb.searchParams.set("state", parsed.searchParams.get("state") ?? "");
          cb.searchParams.set("iss", "https://evil.example");
          const res = await fetch(cb.toString());
          expect(res.status).toBe(400);
        },
      }),
    ).rejects.toMatchObject({ exitCode: EXIT_CODES.AUTH });
    expect(existsSync(configPath)).toBe(false);

    await expect(
      runLoopbackLogin({
        apiUrl: "https://api.sumdoor.test",
        configPath,
        profileName: "default",
        fetch: issFetch,
        openBrowser: async (authUrl) => {
          const parsed = new URL(authUrl);
          const cb = new URL(parsed.searchParams.get("redirect_uri") ?? "");
          cb.searchParams.set("code", "sumdoor_code_2");
          cb.searchParams.set("state", parsed.searchParams.get("state") ?? "");
          const res = await fetch(cb.toString());
          expect(res.status).toBe(400);
        },
      }),
    ).rejects.toMatchObject({ exitCode: EXIT_CODES.AUTH });
    expect(existsSync(configPath)).toBe(false);
  });

  test("rejects prototype-polluting profile names and --stdin JSON keys", async () => {
    const rawConfig: unknown = JSON.parse(
      '{"activeProfile":"default","profiles":{"__proto__":{"apiUrl":"https://api.sumdoor.test","authKind":"api_key","apiKey":"sumdoor_pat_x"}}}',
    );
    expect(() => parseCliConfig(rawConfig)).toThrow(/reserved/i);

    const dir = makeTempDir("sumdoor-cli-proto-");
    const configPath = join(dir, "config.json");
    const err1: string[] = [];
    const badProfileCode = await runCli(
      ["node", "sumdoor", "--profile", "__proto__", "auth", "token", "--token-stdin"],
      {
        env: { SUMDOOR_CONFIG_PATH: configPath },
        readStdin: async () => "sumdoor_pat_test\n",
        stderr: (text) => err1.push(text),
      },
    );
    expect(badProfileCode).toBe(EXIT_CODES.USAGE);

    writeCliConfig(configPath, {
      activeProfile: "default",
      profiles: {
        default: {
          apiUrl: "https://api.sumdoor.test",
          authKind: "api_key",
          apiKey: "sumdoor_pat_ok",
        },
      },
    });
    const err2: string[] = [];
    const badStdinCode = await runCli(["node", "sumdoor", "--stdin", "profile", "update"], {
      env: { SUMDOOR_CONFIG_PATH: configPath },
      readStdin: async () => '{"__proto__":{"polluted":true},"fullName":"Ada"}',
      stderr: (text) => err2.push(text),
    });
    expect(badStdinCode).toBe(EXIT_CODES.USAGE);
    expect("polluted" in {}).toBe(false);
  });

  test.each(["tx attach --id t1", "inbox upload"])(
    "%s takes one of --file and --upload-path across flags and JSON input",
    async (command) => {
      const argv = ("node sumdoor --json --dry-run --stdin " + command).split(" ");
      const inbox = command === "inbox upload";
      const attach = async (flags: string[], stdin: Record<string, unknown> = {}) => {
        const out: string[] = [];
        const errors: string[] = [];
        const code = await runCli([...argv, ...flags], {
          env: { SUMDOOR_CONFIG_PATH: join(makeTempDir("sumdoor-cli-attach-"), "config.json") },
          readStdin: async () => JSON.stringify(stdin),
          stdout: (text) => out.push(text),
          stderr: (text) => errors.push(text),
        });
        return {
          code,
          output: out.length ? JSON.parse(out.join("")) : null,
          error: errors.join(""),
        };
      };
      const file = Buffer.from("%PDF-1.7\n%%EOF").toString("base64");
      const uploadPath = "space/uploads/upload";
      expect(
        await attach(inbox ? ["--file", file] : ["--file", file, "--kind", "invoice"]),
      ).toMatchObject({
        code: EXIT_CODES.OK,
        output: inbox
          ? { path: "/v1/inbox/upload", body: { file } }
          : { path: "/v1/transactions/t1/attach", body: { file, kind: "invoice" } },
      });
      expect(await attach(["--upload-path", uploadPath])).toMatchObject({
        code: EXIT_CODES.OK,
        output: { body: { uploadPath } },
      });
      for (const result of [
        await attach(inbox ? [] : ["--kind", "invoice"]),
        await attach(["--file", file, "--upload-path", uploadPath]),
        await attach(["--file", file], { uploadPath }),
      ]) {
        expect(result).toEqual({
          code: EXIT_CODES.USAGE,
          output: null,
          error: "Provide exactly one of --file and --upload-path\n",
        });
      }
    },
  );

  test("a flag inside value changes its own field of the --stdin JSON and leaves the other fields", async () => {
    const set =
      "node sumdoor --stdin --dry-run --json accounts set-valuation --id a1 --date 2026-10-31".split(
        " ",
      );
    const bodyOf = async (stdin: unknown, flags: readonly string[]) => {
      const out: string[] = [];
      const code = await runCli([...set, ...flags], {
        env: { SUMDOOR_CONFIG_PATH: join(makeTempDir("sumdoor-cli-nested-"), "config.json") },
        readStdin: async () => JSON.stringify(stdin),
        stdout: (text) => out.push(text),
        stderr: (text) => out.push(text),
      });
      return [code, JSON.parse(out.join("")).body];
    };
    const value = { amountMinor: 100, currency: "GBP" };
    const input = { value, kind: "reconciliation" };

    expect(await bodyOf(input, ["--amount-minor", "250"])).toEqual([
      EXIT_CODES.OK,
      { value: { amountMinor: 250, currency: "GBP" }, kind: "reconciliation" },
    ]);
    expect(await bodyOf(input, ["--amount-minor", "250", "--currency", "EUR"])).toEqual([
      EXIT_CODES.OK,
      { value: { amountMinor: 250, currency: "EUR" }, kind: "reconciliation" },
    ]);
    expect(await bodyOf(input, [])).toEqual([EXIT_CODES.OK, input]);
    expect(await bodyOf({ value: "text" }, ["--currency", "EUR"])).toEqual([
      EXIT_CODES.OK,
      { value: { currency: "EUR" } },
    ]);
  });

  test("blocks cross-origin credential leakage, runs --dry-run offline, and handles --agent / --no-browser --json login", async () => {
    const dir = makeTempDir("sumdoor-cli-guard-");
    const configPath = join(dir, "config.json");
    let fetchCalls = 0;

    const dryOut: string[] = [];
    const dryCode = await runCli(
      ["node", "sumdoor", "--dry-run", "--json", "profile", "update", "--full-name", "Offline"],
      {
        env: { SUMDOOR_CONFIG_PATH: configPath },
        stdout: (text) => dryOut.push(text),
        fetch: async () => {
          fetchCalls += 1;
          return new Response("{}", { status: 200 });
        },
      },
    );
    expect(dryCode).toBe(EXIT_CODES.OK);
    expect(fetchCalls).toBe(0);
    expect(JSON.parse(dryOut.join(""))).toEqual({
      dryRun: true,
      method: "PATCH",
      path: "/v1/profile",
      body: { fullName: "Offline" },
    });

    writeCliConfig(configPath, {
      activeProfile: "default",
      profiles: {
        default: {
          apiUrl: "https://api.sumdoor.test",
          authKind: "api_key",
          apiKey: "sumdoor_pat_secret",
        },
      },
    });
    const crossErr: string[] = [];
    const crossCode = await runCli(
      ["node", "sumdoor", "--api-url", "https://evil.example", "profile", "get"],
      {
        env: { SUMDOOR_CONFIG_PATH: configPath },
        stderr: (text) => crossErr.push(text),
        fetch: async () => {
          fetchCalls += 1;
          return new Response("{}", { status: 200 });
        },
      },
    );
    expect(crossCode).toBe(EXIT_CODES.AUTH);
    expect(fetchCalls).toBe(0);
    expect(crossErr.join("")).toContain("different origin");

    const agentErr: string[] = [];
    const agentEvents: CliCommandEvent[] = [];
    const agentCode = await runCli(["node", "sumdoor", "--agent", "auth", "login"], {
      env: { SUMDOOR_CONFIG_PATH: configPath },
      stderr: (text) => agentErr.push(text),
      onCommandEvent: (ev) => agentEvents.push(ev),
    });
    expect(agentCode).toBe(EXIT_CODES.USAGE);
    expect(agentErr.join("")).toContain("auth token --token-stdin");
    expect(agentEvents[0]).toMatchObject({
      event: "CLI Command",
      command: "auth login",
      exitCode: EXIT_CODES.USAGE,
    });

    const noBrowserErr: string[] = [];
    const noBrowserCode = await runCli(
      [
        "node",
        "sumdoor",
        "--json",
        "--api-url",
        "https://api.sumdoor.test",
        "auth",
        "login",
        "--no-browser",
      ],
      {
        env: { SUMDOOR_CONFIG_PATH: configPath },
        loginTimeoutMs: 60,
        stderr: (text) => noBrowserErr.push(text),
        fetch: async (input) => {
          const url = String(input);
          if (url.endsWith("/.well-known/oauth-authorization-server")) {
            return new Response(
              JSON.stringify({
                issuer: "https://api.sumdoor.test",
                authorization_endpoint: "https://app.sumdoor.test/oauth/authorize",
                token_endpoint: "https://api.sumdoor.test/oauth/token",
                registration_endpoint: "https://api.sumdoor.test/oauth/register",
              }),
              { status: 200, headers: { "content-type": "application/json" } },
            );
          }
          return new Response(JSON.stringify({ client_id: "sumdoor_cli_nobrowser" }), {
            status: 201,
            headers: { "content-type": "application/json" },
          });
        },
      },
    );
    expect(noBrowserCode).toBe(EXIT_CODES.AUTH);
    expect(noBrowserErr.join("")).toContain("https://app.sumdoor.test/oauth/authorize");
  });

  test("maps malformed OAuth JSON responses to CliError and settles browser opener errors cleanly", async () => {
    const dir = makeTempDir("sumdoor-cli-errjson-");
    const configPath = join(dir, "config.json");

    await expect(
      discoverAuthorizationServer(
        "https://api.sumdoor.test",
        async () => new Response("<html>502 Bad Gateway</html>", { status: 200 }),
      ),
    ).rejects.toMatchObject({ name: "CliError", exitCode: EXIT_CODES.ERROR });

    const badDcrFetch: FetchLike = async (input) => {
      const url = String(input);
      if (url.endsWith("/.well-known/oauth-authorization-server")) {
        return new Response(
          JSON.stringify({
            issuer: "https://api.sumdoor.test",
            authorization_endpoint: "https://app.sumdoor.test/oauth/authorize",
            token_endpoint: "https://api.sumdoor.test/oauth/token",
            registration_endpoint: "https://api.sumdoor.test/oauth/register",
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response("not-json", { status: 201 });
    };
    await expect(
      runLoopbackLogin({
        apiUrl: "https://api.sumdoor.test",
        configPath,
        profileName: "default",
        fetch: badDcrFetch,
      }),
    ).rejects.toMatchObject({ name: "CliError", exitCode: EXIT_CODES.AUTH });

    await expect(
      ensureValidBearerToken({
        profile: {
          apiUrl: "https://api.sumdoor.test",
          authKind: "oauth",
          clientId: "sumdoor_client_1",
          accessToken: "expired",
          refreshToken: "rt_1",
          expiresAt: 1,
          scope: "read",
        },
        profileName: "default",
        configPath,
        now: () => 100_000,
        fetch: async () => new Response("not-json", { status: 200 }),
      }),
    ).rejects.toMatchObject({ name: "CliError", exitCode: EXIT_CODES.AUTH });

    const validOAuthFetch: FetchLike = async (input) => {
      const url = String(input);
      if (url.endsWith("/.well-known/oauth-authorization-server")) {
        return new Response(
          JSON.stringify({
            issuer: "https://api.sumdoor.test",
            authorization_endpoint: "https://app.sumdoor.test/oauth/authorize",
            token_endpoint: "https://api.sumdoor.test/oauth/token",
            registration_endpoint: "https://api.sumdoor.test/oauth/register",
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.endsWith("/oauth/register")) {
        return new Response(JSON.stringify({ client_id: "sumdoor_client_open" }), {
          status: 201,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(
        JSON.stringify({
          access_token: "sumdoor_at_open",
          token_type: "Bearer",
          expires_in: 3600,
          refresh_token: "sumdoor_rt_open",
          scope: "read",
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    };

    const start = Date.now();
    await expect(
      runLoopbackLogin({
        apiUrl: "https://api.sumdoor.test",
        configPath,
        profileName: "default",
        timeoutMs: 10_000,
        fetch: validOAuthFetch,
        openBrowser: async () => {
          throw new Error("spawn xdg-open ENOENT");
        },
      }),
    ).rejects.toMatchObject({ name: "CliError", exitCode: EXIT_CODES.AUTH });
    expect(Date.now() - start).toBeLessThan(2_000);
    expect(existsSync(configPath)).toBe(false);

    const lateOpenerResult = await runLoopbackLogin({
      apiUrl: "https://api.sumdoor.test",
      configPath,
      profileName: "default",
      fetch: validOAuthFetch,
      openBrowser: async (authUrl) => {
        const parsed = new URL(authUrl);
        const cb = new URL(parsed.searchParams.get("redirect_uri") ?? "");
        cb.searchParams.set("code", "sumdoor_code_ok");
        cb.searchParams.set("state", parsed.searchParams.get("state") ?? "");
        const res = await fetch(cb.toString());
        expect(res.status).toBe(200);
        throw new Error("late opener error after callback succeeded");
      },
    });
    expect(lateOpenerResult.clientId).toBe("sumdoor_client_open");
    expect(existsSync(configPath)).toBe(true);
  });

  test("guards dynamic property lookups with Object.hasOwn in table output and error mapping", () => {
    const table = formatOutput([{ toString: "custom", name: "A" }, { name: "B" }], "table", false);
    expect(table).toContain("custom");
    expect(table).toContain("—");

    const err = cliErrorFromApiFailure(500, Object.create({ error: "inherited-error" }));
    expect(err.message).toBe("Request failed with HTTP 500");
  });

  test("a table prints a state's word, and no control character of a value or a key reaches the terminal", () => {
    const rows = {
      state: "ready",
      data: [
        { name: "\u001b[2JCash\r\n", current: { state: "not_available", reason: "no_balance" } },
        { name: "a\u202eb\u009b1m", current: { state: "ready", data: 0 } },
      ],
    };
    expect(formatOutput(rows, "table", false)).toBe(
      [
        "name        current      ",
        "----------  -------------",
        "\ufffd[2JCash\ufffd\ufffd  not_available",
        "a\ufffdb\ufffd1m      0            ",
        "",
      ].join("\n"),
    );
    expect(formatOutput({ "k\u001b": { nested: "x\u0007" } }, "table", false)).toContain(
      "k\ufffd.nested  x\ufffd",
    );
    expect(formatOutput({ state: "empty" }, "table", false)).toBe("empty\n");
    expect(JSON.parse(formatOutput(rows, "json", false))).toEqual(rows);
  });

  test("[control:B08-S3-CLI-TABLE] a list inside an answer is a table of its own, with each state's word and each column that a row has", () => {
    const answer = {
      state: "partial",
      reason: "history_shallow",
      data: {
        date: "2026-09-15",
        accounts: [
          { accountId: "p", balance: { state: "not_available", reason: "history_shallow" } },
          { accountId: "q", balance: { state: "ready", data: 700 }, source: "derived" },
        ],
      },
    };
    expect(formatOutput(answer, "table", false)).toBe(
      [
        "field      value          ",
        "---------  ---------------",
        "state      partial        ",
        "reason     history_shallow",
        "data.date  2026-09-15     ",
        "",
        "data.accounts",
        "accountId  balance        source ",
        "---------  -------------  -------",
        "p          not_available  —      ",
        "q          700            derived",
        "",
      ].join("\n"),
    );
  });

  test.each([
    [
      "keeps its fields on their own lines with no control character",
      { error: "Conflict\u001b[2J", reason: "a\u0007b" },
      "Conflict\ufffd[2J\nReason: a\ufffdb\nRequest ID: r-1\n",
    ],
    [
      "indents each line after the first, so a value cannot forge a Request ID line",
      { error: "One\nTwo", reason: "a\r\nRequest ID: forged\rb\u001b[2J\n\nc" },
      "One\n  Two\nReason: a\n  Request ID: forged\n  b\ufffd[2J\n  \n  c\nRequest ID: r-1\n",
    ],
  ])("an API refusal on stderr %s", async (_case, refusal, printed) => {
    const configPath = join(makeTempDir("sumdoor-cli-stderr-"), "config.json");
    writeCliConfig(configPath, {
      activeProfile: "default",
      profiles: {
        default: {
          apiUrl: "https://api.sumdoor.test",
          authKind: "api_key",
          apiKey: "sumdoor_pat_x",
        },
      },
    });
    for (const group of ["accounts", "wallets", "categories"]) {
      const err: string[] = [];
      const code = await runCli(["node", "sumdoor", group, "list"], {
        env: { SUMDOOR_CONFIG_PATH: configPath },
        stderr: (text) => err.push(text),
        fetch: async () =>
          Response.json({ ...refusal, code: "CONFLICT", requestId: "r-1" }, { status: 409 }),
      });
      expect([code, err.join("")]).toEqual([EXIT_CODES.ERROR, printed]);
    }
  });

  test("an unexpected error keeps its line breaks, and each later line is indented", async () => {
    const err: string[] = [];
    const code = await runCli(["node", "sumdoor", "auth", "token", "--token-stdin"], {
      stderr: (text) => err.push(text),
      readStdin: () => Promise.reject(new Error("First\u001b[2J\nRequest ID: forged")),
    });
    expect([code, err.join("")]).toEqual([
      EXIT_CODES.ERROR,
      "First\ufffd[2J\n  Request ID: forged\n",
    ]);
  });

  test("the effect of a confirm Door reaches the prompt with no control character", async () => {
    const configPath = join(makeTempDir("sumdoor-cli-prompt-"), "config.json");
    writeCliConfig(configPath, {
      activeProfile: "default",
      profiles: {
        default: {
          apiUrl: "https://api.sumdoor.test",
          authKind: "api_key",
          apiKey: "sumdoor_pat_x",
        },
      },
    });
    const asked: string[] = [];
    const code = await runCli(["node", "sumdoor", "categories", "delete", "--id", "1"], {
      env: { SUMDOOR_CONFIG_PATH: configPath },
      stderr: () => {},
      confirmPrompt: async (effect) => {
        asked.push(effect);
        return false;
      },
      fetch: async () =>
        Response.json(
          {
            error: "Confirmation required",
            code: "CONFIRM_REQUIRED",
            reason: "Deletes \u001b[2J\u202eTea\nProceed? [y/N] y",
            requestId: "r-1",
          },
          { status: 412, headers: { "sumdoor-confirm-token": "sumdoor_cfm_x" } },
        ),
    });
    expect([code, asked]).toEqual([
      EXIT_CODES.DECLINED,
      ["Deletes \ufffd[2J\ufffdTea\n  Proceed? [y/N] y"],
    ]);
  });

  test("declines a confirm Door with exit 4 when isTTY is false and no confirmPrompt is set", async () => {
    const configPath = join(makeTempDir("sumdoor-cli-nontty-"), "config.json");
    writeCliConfig(configPath, {
      activeProfile: "default",
      profiles: {
        default: {
          apiUrl: "https://api.sumdoor.test",
          authKind: "api_key",
          apiKey: "sumdoor_pat_x",
        },
      },
    });
    const code = await runCli(
      ["node", "sumdoor", "--json", "tx", "delete", "--id", "00000000-0000-4000-8000-000000000001"],
      {
        env: { SUMDOOR_CONFIG_PATH: configPath },
        isTTY: false,
        stdout: () => {},
        stderr: () => {},
        fetch: async () =>
          Response.json(
            {
              error: "Confirmation required",
              code: "CONFIRM_REQUIRED",
              reason:
                "Removes 1 transaction from Everyday; it leaves every list, search and report.",
              requestId: "r-2",
            },
            { status: 412, headers: { "sumdoor-confirm-token": "sumdoor_cfm_x" } },
          ),
      },
    );
    expect(code).toBe(EXIT_CODES.DECLINED);
  });

  test("rejects cleartext non-loopback http:// apiUrl across auth and REST requests", async () => {
    const dir = makeTempDir("sumdoor-cli-http-");
    const configPath = join(dir, "config.json");
    const err: string[] = [];

    const tokenCode = await runCli(
      ["node", "sumdoor", "--api-url", "http://api.sumdoor.test", "auth", "token", "--token-stdin"],
      {
        env: { SUMDOOR_CONFIG_PATH: configPath },
        readStdin: async () => "sumdoor_pat_cleartext\n",
        stderr: (text) => err.push(text),
      },
    );
    expect(tokenCode).toBe(EXIT_CODES.USAGE);
    expect(existsSync(configPath)).toBe(false);

    let fetched = false;
    await expect(
      requestRestDoor({
        apiUrl: "http://api.sumdoor.test",
        method: "GET",
        path: "/profile",
        token: "sumdoor_pat_cleartext",
        fetch: async () => {
          fetched = true;
          return new Response("{}", { status: 200 });
        },
      }),
    ).rejects.toMatchObject({ exitCode: EXIT_CODES.USAGE });
    expect(fetched).toBe(false);
  });

  test("emits CLI Command telemetry on pre-request auth and validation failures without double-emitting", async () => {
    const dir = makeTempDir("sumdoor-cli-telemetry-");
    const configPath = join(dir, "config.json");
    const events: CliCommandEvent[] = [];

    const unauthCode = await runCli(["node", "sumdoor", "profile", "get"], {
      env: { SUMDOOR_CONFIG_PATH: configPath },
      stderr: () => {},
      onCommandEvent: (ev) => events.push(ev),
    });
    expect(unauthCode).toBe(EXIT_CODES.AUTH);

    const badStdinCode = await runCli(["node", "sumdoor", "--stdin", "profile", "update"], {
      env: { SUMDOOR_CONFIG_PATH: configPath },
      readStdin: async () => "{not-json",
      stderr: () => {},
      onCommandEvent: (ev) => events.push(ev),
    });
    expect(badStdinCode).toBe(EXIT_CODES.USAGE);
    expect(events).toHaveLength(2);
    expect(events[0]).toMatchObject({
      event: "CLI Command",
      command: "profile get",
      exitCode: EXIT_CODES.AUTH,
    });
    expect(events[1]).toMatchObject({
      event: "CLI Command",
      command: "profile update",
      exitCode: EXIT_CODES.USAGE,
    });
  });

  test("serializes concurrent OAuth refreshes via profile lock and avoids refresh-token replay", async () => {
    const dir = makeTempDir("sumdoor-cli-lock-");
    const configPath = join(dir, "config.json");
    const startMs = 1_700_000_000_000;
    const initialProfile = {
      apiUrl: "https://api.sumdoor.test",
      authKind: "oauth" as const,
      clientId: "sumdoor_client_lock",
      accessToken: "sumdoor_at_expiring",
      refreshToken: "sumdoor_rt_v1",
      expiresAt: startMs + 10_000,
      scope: "read",
      tokenEndpoint: "https://api.sumdoor.test/oauth/token",
    };
    writeCliConfig(configPath, {
      activeProfile: "default",
      profiles: { default: initialProfile },
    });

    const staleLockPath = `${configPath}.default.refresh.lock`;
    writeFileSync(staleLockPath, '{"pid":999999}\n', { mode: 0o600 });
    const oldTime = new Date(Date.now() - 60_000);
    utimesSync(staleLockPath, oldTime, oldTime);

    let activeRefreshToken = "sumdoor_rt_v1";
    let refreshCalls = 0;
    const rotatingFetch: FetchLike = async (_input, init) => {
      refreshCalls += 1;
      const form = new URLSearchParams(String(init?.body));
      const provided = form.get("refresh_token");
      await new Promise((resolve) => setTimeout(resolve, 40));
      if (provided !== activeRefreshToken) {
        activeRefreshToken = "";
        return new Response(JSON.stringify({ error: "invalid_grant" }), { status: 400 });
      }
      activeRefreshToken = "sumdoor_rt_v2";
      return new Response(
        JSON.stringify({
          access_token: "sumdoor_at_v2",
          token_type: "Bearer",
          expires_in: 7200,
          refresh_token: "sumdoor_rt_v2",
          scope: "read",
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    };

    const [tokenA, tokenB] = await Promise.all([
      ensureValidBearerToken({
        profile: initialProfile,
        profileName: "default",
        configPath,
        fetch: rotatingFetch,
        now: () => startMs,
      }),
      ensureValidBearerToken({
        profile: initialProfile,
        profileName: "default",
        configPath,
        fetch: rotatingFetch,
        now: () => startMs,
      }),
    ]);

    expect(refreshCalls).toBe(1);
    expect(tokenA).toBe("sumdoor_at_v2");
    expect(tokenB).toBe("sumdoor_at_v2");
    expect(existsSync(staleLockPath)).toBe(false);
  });

  test("preserves sibling profiles when two different profiles refresh concurrently in the same config", async () => {
    const dir = makeTempDir("sumdoor-cli-multi-profile-");
    const configPath = join(dir, "config.json");
    const startMs = 1_700_000_000_000;
    const profileA = {
      apiUrl: "https://api.sumdoor.test",
      authKind: "oauth" as const,
      clientId: "sumdoor_client_a",
      accessToken: "sumdoor_at_a1",
      refreshToken: "sumdoor_rt_a1",
      expiresAt: startMs + 10_000,
      scope: "read",
      tokenEndpoint: "https://api.sumdoor.test/oauth/token",
    };
    const profileB = {
      apiUrl: "https://api.sumdoor.test",
      authKind: "oauth" as const,
      clientId: "sumdoor_client_b",
      accessToken: "sumdoor_at_b1",
      refreshToken: "sumdoor_rt_b1",
      expiresAt: startMs + 10_000,
      scope: "read",
      tokenEndpoint: "https://api.sumdoor.test/oauth/token",
    };
    writeCliConfig(configPath, {
      activeProfile: "alpha",
      profiles: { alpha: profileA, beta: profileB },
    });

    const staggeredFetch: FetchLike = async (_input, init) => {
      const form = new URLSearchParams(String(init?.body));
      const clientId = form.get("client_id");
      const delayMs = clientId === "sumdoor_client_a" ? 25 : 65;
      await new Promise((resolve) => setTimeout(resolve, delayMs));
      const suffix = clientId === "sumdoor_client_a" ? "a2" : "b2";
      return new Response(
        JSON.stringify({
          access_token: `sumdoor_at_${suffix}`,
          token_type: "Bearer",
          expires_in: 7200,
          refresh_token: `sumdoor_rt_${suffix}`,
          scope: "read",
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    };

    const [tokA, tokB] = await Promise.all([
      ensureValidBearerToken({
        profile: profileA,
        profileName: "alpha",
        configPath,
        fetch: staggeredFetch,
        now: () => startMs,
      }),
      ensureValidBearerToken({
        profile: profileB,
        profileName: "beta",
        configPath,
        fetch: staggeredFetch,
        now: () => startMs,
      }),
    ]);

    expect(tokA).toBe("sumdoor_at_a2");
    expect(tokB).toBe("sumdoor_at_b2");
    const persisted = readCliConfig(configPath);
    expect(
      persisted.profiles.alpha?.authKind === "oauth" ? persisted.profiles.alpha.refreshToken : null,
    ).toBe("sumdoor_rt_a2");
    expect(
      persisted.profiles.beta?.authKind === "oauth" ? persisted.profiles.beta.refreshToken : null,
    ).toBe("sumdoor_rt_b2");
  });

  test("npm pack of @sumdoor/cli installs cleanly and runs --version", () => {
    const packDir = makeTempDir("sumdoor-cli-pack-");
    const installDir = makeTempDir("sumdoor-cli-install-");
    execFileSync("bun", ["run", "build"], { cwd: PACKAGE_ROOT, stdio: "pipe" });
    const packStdout = execFileSync("npm", ["pack", "--pack-destination", packDir], {
      cwd: PACKAGE_ROOT,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    const tarballName = packStdout
      .trim()
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.endsWith(".tgz"))
      .at(-1);
    expect(tarballName).toBeDefined();
    const tarballPath = join(packDir, tarballName ?? "");

    execFileSync("bun", ["init", "-y"], { cwd: installDir, stdio: "pipe" });
    execFileSync("bun", ["add", tarballPath], { cwd: installDir, stdio: "pipe" });
    const versionOut = execFileSync("bunx", ["--bun", "sumdoor", "--version"], {
      cwd: installDir,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    expect(versionOut.trim()).toBe(CLI_VERSION);

    const bunImports = execFileSync(
      "bun",
      [
        "-e",
        [
          'import { CLI_VERSION } from "@sumdoor/cli";',
          'import { CLI_WORDMARK } from "@sumdoor/cli/brand";',
          'import { CLI_WORDMARK as BANNER_WORDMARK } from "@sumdoor/cli/banner";',
          'import { CLI_COMMANDS } from "@sumdoor/cli/commands";',
          'import commandsJson from "@sumdoor/cli/commands.json";',
          "console.log(JSON.stringify({ CLI_VERSION, CLI_WORDMARK, BANNER_WORDMARK, commandsCount: CLI_COMMANDS.length, jsonCount: commandsJson.length }));",
        ].join(" "),
      ],
      { cwd: installDir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
    );
    expect(JSON.parse(bunImports)).toEqual({
      CLI_VERSION,
      CLI_WORDMARK: "sumdoor",
      BANNER_WORDMARK: "sumdoor",
      commandsCount: CLI_COMMANDS.length,
      jsonCount: CLI_COMMANDS.length,
    });

    const nodeImports = execFileSync(
      "node",
      [
        "--input-type=module",
        "-e",
        [
          'import { CLI_VERSION } from "@sumdoor/cli";',
          'import { CLI_WORDMARK } from "@sumdoor/cli/brand";',
          'import { CLI_WORDMARK as BANNER_WORDMARK } from "@sumdoor/cli/banner";',
          'import { CLI_COMMANDS } from "@sumdoor/cli/commands";',
          'import commandsJson from "@sumdoor/cli/commands.json" with { type: "json" };',
          "console.log(JSON.stringify({ CLI_VERSION, CLI_WORDMARK, BANNER_WORDMARK, commandsCount: CLI_COMMANDS.length, jsonCount: commandsJson.length }));",
        ].join(" "),
      ],
      { cwd: installDir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
    );
    expect(JSON.parse(nodeImports)).toEqual({
      CLI_VERSION,
      CLI_WORDMARK: "sumdoor",
      BANNER_WORDMARK: "sumdoor",
      commandsCount: CLI_COMMANDS.length,
      jsonCount: CLI_COMMANDS.length,
    });
  }, 30_000);
});

test("[control:B18-HELP] Merchant help includes the Scope, flags and confirmation steps for each command", async () => {
  for (const [verb, flag] of [
    ["get", "id"],
    ["search", "query"],
    ["assign", "apply-to-similar"],
    ["submit", "consent"],
    ["override", "upload-path"],
    ["review-queue", "view"],
    ["approve", "alias-kind"],
    ["reject", "submission-id"],
    ["update", "terms-url"],
    ["retire", "reason"],
    ["merge", "loser-id"],
    ["merge", "winner-id"],
    ["takedown", "lifted"],
  ] as const) {
    const output: string[] = [];
    const exit = await runCli(["node", "sumdoor", "merchants", verb, "--help"], {
      stdout: (text) => output.push(text),
    });
    expect(exit).toBe(EXIT_CODES.OK);
    const help = output.join("").replace(/\s+/g, " ");
    const entry = CLI_COMMANDS.find((row) => row.command === `merchants ${verb}`);
    if (!entry) throw new Error(`Missing Merchant command ${verb}`);
    expect(help).toContain(entry.scope);
    expect(help).toContain(`--${flag}`);
    const admin = entry.scope === "merchants.admin";
    expect(help.includes("AAL2")).toBe(admin);
    for (const option of ["--dry-run", "--yes"])
      expect(help.includes(option)).toBe(admin && entry.method === "POST");
  }
});
