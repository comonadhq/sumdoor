import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { createHash } from "node:crypto";

import type { McpToolCallEvent } from "@sumdoor/mcp";
import { sql } from "drizzle-orm";
import { Hono } from "hono";
import { requestId } from "hono/request-id";
import { z } from "zod";

import { dataOf, openFourDoors } from "../__tests__/four-doors";
import {
  asServiceRole,
  keepPatReadLastUsed,
  openDatabase,
  OTHER_ID,
  OWNER_ID,
  SEED_PAT_READ,
  serveJwks,
  spaceIdOf,
  type TestJwks,
  withPinnedDay,
} from "../__tests__/harness";
import { buildRegistry } from "../api/registry";
import { createPrincipalResolver, jwksFrom } from "../api/resolve-principal";
import { createToday } from "../api/today";
import { createApp } from "../app";
import type { AuthVariables } from "../rest/middleware/auth";
import { mcpRouter } from "../rest/routers/mcp";
import { readMcpInstructionContext } from "../services/access/read-contracts";
import { receiptPdf } from "../services/ledger/__tests__/pdf-fixture";
import { ATTACHMENT_RESULT } from "../services/ledger/transaction-attachments";
import { appRouter } from "../trpc/routers/_app";
import { resolveMcpInstructions } from "./server";

const MODERN_META = {
  "io.modelcontextprotocol/protocolVersion": "2026-07-28",
  "io.modelcontextprotocol/clientCapabilities": {},
};

const TOOLS_LIST = z.object({
  result: z.object({
    tools: z.array(z.object({ name: z.string() })),
  }),
});

const TOOL_CALL = z.object({
  result: z.object({
    isError: z.boolean().optional(),
    content: z.array(z.object({ type: z.literal("text"), text: z.string() })).min(1),
  }),
});

const DISCOVER = z.object({
  result: z.object({
    instructions: z.string(),
    supportedVersions: z.array(z.string()),
  }),
});

function mcpPost(body: unknown, headers: Record<string, string>) {
  const json = JSON.stringify(body);
  return new Request("https://api.sumdoor.com/mcp", {
    method: "POST",
    headers: {
      host: "api.sumdoor.com",
      origin: "https://claude.ai",
      "content-type": "application/json",
      "content-length": String(Buffer.byteLength(json)),
      accept: "application/json, text/event-stream",
      ...headers,
    },
    body: json,
  });
}

async function insertKey(
  database: ReturnType<typeof openDatabase>,
  params: {
    readonly userId: string;
    readonly spaceId: string;
    readonly scopes: readonly string[];
    readonly disabledTools?: readonly string[];
  },
) {
  const id = crypto.randomUUID();
  const token = `sumdoor_pat_mcp_${createHash("sha256").update(id).digest("hex").slice(0, 28)}`;
  const hash = createHash("sha256").update(token).digest("hex");
  const scopesSql = sql`array[${sql.join(
    params.scopes.map((s) => sql`${s}`),
    sql`, `,
  )}]::text[]`;
  const disabled = params.disabledTools ?? [];
  const disabledSql =
    disabled.length === 0
      ? sql`array[]::text[]`
      : sql`array[${sql.join(
          disabled.map((d) => sql`${d}`),
          sql`, `,
        )}]::text[]`;
  await asServiceRole(
    database,
    sql`insert into private.api_keys (id, user_id, space_id, name, hash, prefix, hint, scopes, disabled_tools)
      values (${id}, ${params.userId}, ${params.spaceId}, ${`mcp-test-${id.slice(0, 8)}`}, ${hash},
        'sumdoor_pat_', '0000', ${scopesSql}, ${disabledSql})`,
  );
  return { id, token };
}

describe("MCP route filtering, disabled_tools, 403 hidden-tool, and execution (B05/S4) [control:MCP-filter]", () => {
  const db = openDatabase();
  const telemetry: McpToolCallEvent[] = [];
  const createdKeyIds: string[] = [];
  const doors = buildRegistry(appRouter);

  let jwksServer: TestJwks;
  let app: Hono<{ Variables: AuthVariables }>;
  let ownerSpaceId = "";
  let readOnlyKey = "";
  let allKey = "";
  let disabledUpdateKey = "";
  let ownerJwt = "";

  beforeAll(async () => {
    jwksServer = await serveJwks();
    ownerSpaceId = await spaceIdOf(db, OWNER_ID);
    const { resolve } = createPrincipalResolver({
      database: db,
      jwks: jwksFrom({ SUPABASE_JWKS_URL: jwksServer.jwksUrl }),
    });
    app = new Hono<{ Variables: AuthVariables }>().use(requestId()).route(
      "/",
      mcpRouter({
        database: db,
        router: appRouter,
        doors,
        resolve,
        serverUrl: "https://api.sumdoor.com",
        appUrl: "https://app.sumdoor.com",
        env: {
          SUMDOOR_ENCRYPTION_KEY: "test-encryption-key-for-mcp-filter-suite",
        },
        onToolCalled: (event) => telemetry.push(event),
        now: () => new Date("2026-11-24T12:00:00Z"),
      }),
    );

    const readKey = await insertKey(db, {
      userId: OWNER_ID,
      spaceId: ownerSpaceId,
      scopes: ["profile.read"],
    });
    readOnlyKey = readKey.token;
    createdKeyIds.push(readKey.id);

    const fullKey = await insertKey(db, {
      userId: OWNER_ID,
      spaceId: ownerSpaceId,
      scopes: ["profile.read", "profile.write"],
    });
    allKey = fullKey.token;
    createdKeyIds.push(fullKey.id);

    const disabledKey = await insertKey(db, {
      userId: OWNER_ID,
      spaceId: ownerSpaceId,
      scopes: ["profile.read", "profile.write"],
      disabledTools: ["profile_update"],
    });
    disabledUpdateKey = disabledKey.token;
    createdKeyIds.push(disabledKey.id);

    ownerJwt = await jwksServer.sign(OWNER_ID);
  });

  afterAll(async () => {
    for (const keyId of createdKeyIds) {
      await asServiceRole(db, sql`delete from private.api_keys where id = ${keyId}`);
    }
    await jwksServer.stop();
    await db.$client.end();
  });

  test("unauthenticated request receives 401 with byte-exact WWW-Authenticate resource_metadata challenge", async () => {
    const res = await app.fetch(
      mcpPost(
        {
          jsonrpc: "2.0",
          id: 1,
          method: "tools/list",
          params: { _meta: MODERN_META },
        },
        {
          "mcp-protocol-version": "2026-07-28",
          "mcp-method": "tools/list",
        },
      ),
    );
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toBe(
      'Bearer resource_metadata="https://api.sumdoor.com/.well-known/oauth-protected-resource", scope="read"',
    );
  });

  test("foreign Host or Origin is refused with 403 before tool dispatch", async () => {
    const badHost = await app.fetch(
      mcpPost(
        {
          jsonrpc: "2.0",
          id: 1,
          method: "tools/list",
          params: { _meta: MODERN_META },
        },
        {
          host: "evil.example",
          authorization: `Bearer ${readOnlyKey}`,
          "mcp-protocol-version": "2026-07-28",
          "mcp-method": "tools/list",
        },
      ),
    );
    expect(badHost.status).toBe(403);

    const badOrigin = await app.fetch(
      mcpPost(
        {
          jsonrpc: "2.0",
          id: 1,
          method: "tools/list",
          params: { _meta: MODERN_META },
        },
        {
          origin: "https://evil.example",
          authorization: `Bearer ${readOnlyKey}`,
          "mcp-protocol-version": "2026-07-28",
          "mcp-method": "tools/list",
        },
      ),
    );
    expect(badOrigin.status).toBe(403);
  });

  test("tools/list exposes exact scope-filtered catalogue and hides disabled_tools", async () => {
    const listFor = async (token: string) => {
      const res = await app.fetch(
        mcpPost(
          {
            jsonrpc: "2.0",
            id: 1,
            method: "tools/list",
            params: { _meta: MODERN_META },
          },
          {
            authorization: `Bearer ${token}`,
            "mcp-protocol-version": "2026-07-28",
            "mcp-method": "tools/list",
          },
        ),
      );
      expect(res.status).toBe(200);
      return TOOLS_LIST.parse(await res.json())
        .result.tools.map((tool) => tool.name)
        .sort();
    };

    expect(await listFor(readOnlyKey)).toEqual([
      "onboarding_get",
      "profile_get",
      "profile_options",
    ]);
    expect(await listFor(allKey)).toEqual([
      "onboarding_get",
      "profile_get",
      "profile_options",
      "profile_update",
    ]);
    expect(await listFor(disabledUpdateKey)).toEqual([
      "onboarding_get",
      "profile_get",
      "profile_options",
    ]);
    for (const { scopes, disabledTools, expected } of [
      {
        scopes: ["notifications.read"],
        disabledTools: [],
        expected: ["notifications_list", "notifications_settings_get"],
      },
      {
        scopes: ["notifications.write"],
        disabledTools: ["notifications_mark_read"],
        expected: ["activities_undo", "notifications_settings_update"],
      },
      {
        scopes: ["documents.read"],
        disabledTools: [],
        expected: ["documents_download", "documents_get", "documents_list"],
      },
      {
        scopes: ["documents.read"],
        disabledTools: ["documents_download"],
        expected: ["documents_get", "documents_list"],
      },
      {
        scopes: ["transfers.read"],
        disabledTools: [],
        expected: ["transfers_list", "transfers_suggestions"],
      },
      {
        scopes: ["transfers.write"],
        disabledTools: [],
        expected: ["transfers_link_pair", "transfers_reject", "transfers_unlink"],
      },
      { scopes: ["rules.read"], disabledTools: [], expected: ["rules_list", "rules_preview"] },
      {
        scopes: ["rules.write"],
        disabledTools: [],
        expected: ["rules_apply_rule", "rules_create", "rules_delete", "rules_update"],
      },
      {
        scopes: ["rules.read", "rules.write"],
        disabledTools: ["rules_preview", "rules_apply_rule"],
        expected: ["rules_create", "rules_delete", "rules_list", "rules_update"],
      },
    ]) {
      const key = await insertKey(db, {
        userId: OWNER_ID,
        spaceId: ownerSpaceId,
        scopes,
        disabledTools,
      });
      createdKeyIds.push(key.id);
      expect(await listFor(key.token)).toEqual(expected);
    }
    for (const { scopes, disabledTools, expected } of [
      {
        scopes: ["transactions.read"],
        disabledTools: [],
        expected: ["duplicates_find", "duplicates_summary", "reconcile_status"],
      },
      {
        scopes: ["transactions.write"],
        disabledTools: [],
        expected: ["duplicates_dismiss", "duplicates_merge", "reconcile_start"],
      },
      {
        scopes: ["transactions.write"],
        disabledTools: ["duplicates_merge", "reconcile_start"],
        expected: ["duplicates_dismiss"],
      },
    ]) {
      const key = await insertKey(db, {
        userId: OWNER_ID,
        spaceId: ownerSpaceId,
        scopes,
        disabledTools,
      });
      createdKeyIds.push(key.id);
      expect(
        (await listFor(key.token)).filter(
          (name) => name.startsWith("duplicates_") || name.startsWith("reconcile_"),
        ),
      ).toEqual(expected);
    }
    expect(await listFor(ownerJwt)).toEqual([
      "accounts_balances",
      "accounts_create_manual",
      "accounts_get",
      "accounts_history",
      "accounts_kinds",
      "accounts_list",
      "accounts_set_valuation",
      "accounts_update",
      "accounts_valuations",
      "activities_undo",
      "categories_create",
      "categories_delete",
      "categories_list",
      "categories_update",
      "documents_download",
      "documents_get",
      "documents_list",
      "duplicates_dismiss",
      "duplicates_find",
      "duplicates_merge",
      "duplicates_summary",
      "export_transactions",
      "fx_rates_convert",
      "fx_rates_get",
      "imports_confirm",
      "imports_create",
      "imports_list",
      "imports_preview",
      "imports_propose_mapping",
      "imports_undo",
      "inbox_address",
      "inbox_confirm_match",
      "inbox_create_transaction",
      "inbox_decline_match",
      "inbox_delete",
      "inbox_get",
      "inbox_list",
      "inbox_match",
      "inbox_rotate_address",
      "inbox_set_sender_block",
      "inbox_unmatch",
      "inbox_upload",
      "job_status",
      "merchants_approve",
      "merchants_assign",
      "merchants_get",
      "merchants_merge",
      "merchants_override",
      "merchants_reject",
      "merchants_retire",
      "merchants_review_queue",
      "merchants_search",
      "merchants_submit",
      "merchants_takedown",
      "merchants_update",
      "notifications_list",
      "notifications_mark_read",
      "notifications_settings_get",
      "notifications_settings_update",
      "onboarding_get",
      "profile_get",
      "profile_options",
      "profile_update",
      "reconcile_start",
      "reconcile_status",
      "reports_cash_flow",
      "reports_fees_and_interest",
      "reports_fixed_vs_variable",
      "reports_net_worth",
      "reports_sankey",
      "reports_savings_rate",
      "reports_spending_by_category",
      "rules_apply_rule",
      "rules_create",
      "rules_delete",
      "rules_list",
      "rules_preview",
      "rules_update",
      "search_global",
      "tags_list",
      "transactions_attach",
      "transactions_create",
      "transactions_delete",
      "transactions_detach",
      "transactions_exclude",
      "transactions_get",
      "transactions_list",
      "transactions_mark_transfer",
      "transactions_search",
      "transactions_split",
      "transactions_update",
      "transactions_update_bulk",
      "transfers_link_pair",
      "transfers_list",
      "transfers_reject",
      "transfers_suggestions",
      "transfers_unlink",
      "wallets_list",
      "wallets_upsert",
    ]);
  });

  test("calling a scope-hidden, disabled, or unknown tool answers HTTP 403 and never 404", async () => {
    const callTool = (token: string, name: string, args: Record<string, unknown> = {}) =>
      app.fetch(
        mcpPost(
          {
            jsonrpc: "2.0",
            id: 2,
            method: "tools/call",
            params: { name, arguments: args, _meta: MODERN_META },
          },
          {
            authorization: `Bearer ${token}`,
            "mcp-protocol-version": "2026-07-28",
            "mcp-method": "tools/call",
            "mcp-name": name,
          },
        ),
      );

    const scopeHidden = await callTool(readOnlyKey, "profile_update", {
      fullName: "Nope",
    });
    expect(scopeHidden.status).toBe(403);
    expect(await scopeHidden.json()).toMatchObject({
      code: "SCOPE_REQUIRED",
      requiredScope: "profile.write",
    });

    const disabledHidden = await callTool(disabledUpdateKey, "profile_update", {
      fullName: "Nope",
    });
    expect(disabledHidden.status).toBe(403);
    expect(await disabledHidden.json()).toMatchObject({ code: "FORBIDDEN" });

    const unknownHidden = await callTool(readOnlyKey, "nonexistent_tool");
    expect(unknownHidden.status).toBe(403);
    expect(await unknownHidden.json()).toMatchObject({ code: "FORBIDDEN" });
  });

  test("[control:T31-MCP-DAY] server/discover embeds instructions with the pinned day, locale, timezone, and base currency, and profile_get executes with redacted telemetry", async () => {
    const discoverRes = await withPinnedDay("2026-10-31", async () =>
      app.fetch(
        mcpPost(
          {
            jsonrpc: "2.0",
            id: 3,
            method: "server/discover",
            params: { _meta: MODERN_META },
          },
          {
            authorization: `Bearer ${readOnlyKey}`,
            "mcp-protocol-version": "2026-07-28",
            "mcp-method": "server/discover",
          },
        ),
      ),
    );
    expect(discoverRes.status).toBe(200);
    const discover = DISCOVER.parse(await discoverRes.json());
    expect(discover.result.instructions).toContain("Today is 2026-10-31.");
    expect(discover.result.instructions).toContain("GBP");

    const beforeCount = telemetry.length;
    const callRes = await app.fetch(
      mcpPost(
        {
          jsonrpc: "2.0",
          id: 4,
          method: "tools/call",
          params: { name: "profile_get", arguments: {}, _meta: MODERN_META },
        },
        {
          authorization: `Bearer ${readOnlyKey}`,
          "mcp-protocol-version": "2026-07-28",
          "mcp-method": "tools/call",
          "mcp-name": "profile_get",
        },
      ),
    );
    expect(callRes.status).toBe(200);
    const call = TOOL_CALL.parse(await callRes.json());
    expect(call.result.isError).toBeUndefined();
    const profile: unknown = JSON.parse(call.result.content[0]?.text ?? "{}");
    expect(profile).toMatchObject({
      id: OWNER_ID,
      space: { id: ownerSpaceId, baseCurrency: "GBP" },
    });

    const recorded = telemetry.slice(beforeCount);
    expect(recorded).toHaveLength(1);
    expect(recorded[0]).toMatchObject({
      event: "MCP Tool Called",
      tool: "profile_get",
      authKind: "api_key",
      errored: false,
    });
    expect(Object.keys(recorded[0] ?? {}).sort()).toEqual([
      "authKind",
      "durationMs",
      "errored",
      "event",
      "tool",
    ]);
  });

  test("invalid tool input returns an MCP isError result carrying the REST BAD_REQUEST error body", async () => {
    const res = await app.fetch(
      mcpPost(
        {
          jsonrpc: "2.0",
          id: 5,
          method: "tools/call",
          params: {
            name: "profile_update",
            arguments: { homeCountry: "INVALID_COUNTRY" },
            _meta: MODERN_META,
          },
        },
        {
          authorization: `Bearer ${allKey}`,
          "mcp-protocol-version": "2026-07-28",
          "mcp-method": "tools/call",
          "mcp-name": "profile_update",
        },
      ),
    );
    expect(res.status).toBe(200);
    const call = TOOL_CALL.parse(await res.json());
    expect(call.result.isError).toBe(true);
    const errBody: unknown = JSON.parse(call.result.content[0]?.text ?? "{}");
    expect(errBody).toMatchObject({
      code: "BAD_REQUEST",
      error: "Invalid input",
    });
  });

  test.each(["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05", "omitted"])(
    "a writer can attach a 5 MiB PDF with legacy protocol %s",
    async (version) => {
      const [row] = await asServiceRole(
        db,
        sql`select id from public.transactions
        where space_id = ${ownerSpaceId} and removed_at is null order by id limit 1`,
      );
      const id = z.guid().parse(row?.id);
      const key = await insertKey(db, {
        userId: OWNER_ID,
        spaceId: ownerSpaceId,
        scopes: ["transactions.write"],
      });
      createdKeyIds.push(key.id);
      const pdf = await receiptPdf("Receipt", 5 * 1024 * 1024);
      const res = await app.fetch(
        mcpPost(
          {
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: {
              name: "transactions_attach",
              arguments: { id, file: pdf.toString("base64") },
            },
          },
          {
            authorization: `Bearer ${key.token}`,
            ...(version === "omitted" ? {} : { "mcp-protocol-version": version }),
          },
        ),
      );
      expect(res.status).toBe(200);
      const event = (await res.text()).match(/^data: (.+)$/m);
      const { result } = TOOL_CALL.parse(JSON.parse(event?.[1] ?? "{}"));
      expect(result.isError).toBeUndefined();
      const attached = ATTACHMENT_RESULT.parse(JSON.parse(result.content[0]?.text ?? "{}"));
      const doors = await openFourDoors(db);
      try {
        const removed = await doors.confirmed("rest", {
          procedure: "transactions.detach",
          bearer: key.token,
          input: { id, attachmentId: attached.attachmentId },
          requestId: crypto.randomUUID(),
        });
        expect(dataOf(removed)).toEqual(attached);
      } finally {
        await doors.close();
      }
    },
  );

  test.each(["2026-07-28", "2025-11-25"])(
    "rejects oversized calls before reading when no visible tool can accept files on %s",
    async (version) => {
      const restore = await keepPatReadLastUsed(db);
      const disabled = await insertKey(db, {
        userId: OWNER_ID,
        spaceId: ownerSpaceId,
        scopes: ["transactions.write"],
        disabledTools: ["transactions_attach", "imports_create"],
      });
      createdKeyIds.push(disabled.id);
      try {
        const file = "A".repeat(4 * 1024 * 1024);
        for (const token of [SEED_PAT_READ, readOnlyKey, disabled.token]) {
          for (const method of ["tools/list", "tools/call"]) {
            const name = "transactions_attach";
            const params =
              method === "tools/call" ? { name, arguments: { file } } : { cursor: file };
            const body = { jsonrpc: "2.0", id: 1, method, params };
            const request = mcpPost(body, {
              authorization: `Bearer ${token}`,
              "mcp-protocol-version": version,
              ...(version === "2026-07-28" ? { "mcp-method": method, "mcp-name": name } : {}),
            });
            expect((await app.fetch(request)).status).toBe(413);
            const legacyCanProposeMapping = version === "2025-11-25" && token === SEED_PAT_READ;
            expect(request.bodyUsed).toBe(legacyCanProposeMapping);
          }
        }
      } finally {
        await restore();
      }
    },
  );

  test("a modern writer needs both attach headers before the router reads a large body", async () => {
    for (const [method, name] of [
      ["tools/list", "transactions_attach"],
      ["tools/call", "profile_update"],
    ] as const) {
      const request = mcpPost(
        { jsonrpc: "2.0", id: 1, method, params: { name } },
        {
          authorization: `Bearer ${ownerJwt}`,
          "mcp-protocol-version": "2026-07-28",
          "mcp-method": method,
          "mcp-name": name,
          "content-length": String(4 * 1024 * 1024 + 1),
        },
      );
      expect((await app.fetch(request)).status).toBe(413);
      expect(request.bodyUsed).toBe(false);
    }
  });

  test("only the file in a transactions_attach call has room beyond the MCP body limit", async () => {
    const large = "A".repeat(4 * 1024 * 1024);
    const send = (name: string, args: object, bearer = ownerJwt) =>
      app.fetch(
        mcpPost(
          { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } },
          { authorization: `Bearer ${bearer}`, "mcp-protocol-version": "2025-11-25" },
        ),
      );
    expect((await send("profile_update", { file: large })).status).toBe(413);
    expect((await send("transactions_attach", { uploadPath: large })).status).toBe(413);
    const denied = await send("transactions_attach", { file: "YQ==" }, readOnlyKey);
    expect(denied.status).toBe(403);
    expect(await denied.json()).toMatchObject({
      code: "SCOPE_REQUIRED",
      requiredScope: "transactions.write",
    });
  });

  test("handles malformed JSON (400), empty body (400), non-JSON Content-Type (415), oversized payload (413), GET (405), Mcp-Name mismatch (400), and legacy/batch hidden tools (403)", async () => {
    const authHeaders = {
      host: "api.sumdoor.com",
      origin: "https://claude.ai",
      authorization: `Bearer ${readOnlyKey}`,
      accept: "application/json, text/event-stream",
    };

    const badJson = await app.fetch(
      new Request("https://api.sumdoor.com/mcp", {
        method: "POST",
        headers: { ...authHeaders, "content-type": "application/json" },
        body: "{not-json",
      }),
    );
    expect(badJson.status).toBe(400);

    const emptyPost = await app.fetch(
      new Request("https://api.sumdoor.com/mcp", {
        method: "POST",
        headers: { ...authHeaders, "content-type": "application/json" },
        body: "",
      }),
    );
    expect(emptyPost.status).toBe(400);

    const spoofedMediaType = await app.fetch(
      new Request("https://api.sumdoor.com/mcp", {
        method: "POST",
        headers: {
          ...authHeaders,
          "content-type": "text/plain; x=application/json",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "profile_update", arguments: {} },
        }),
      }),
    );
    expect(spoofedMediaType.status).toBe(415);

    const tooLarge = await app.fetch(
      new Request("https://api.sumdoor.com/mcp", {
        method: "POST",
        headers: {
          ...authHeaders,
          "content-type": "application/json",
          "content-length": String(5 * 1024 * 1024),
        },
        body: "{}",
      }),
    );
    expect(tooLarge.status).toBe(413);

    let chunksSent = 0;
    const chunk = new Uint8Array(600 * 1024);
    const oversizedStream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (chunksSent >= 10) {
          controller.close();
          return;
        }
        chunksSent += 1;
        controller.enqueue(chunk);
      },
    });
    const streamedTooLarge = await app.fetch(
      new Request("https://api.sumdoor.com/mcp", {
        method: "POST",
        headers: { ...authHeaders, "content-type": "application/json" },
        body: oversizedStream,
      }),
    );
    expect(streamedTooLarge.status).toBe(413);
    expect(chunksSent).toBeLessThan(10);

    const getRes = await app.fetch(
      new Request("https://api.sumdoor.com/mcp", {
        method: "GET",
        headers: authHeaders,
      }),
    );
    expect(getRes.status).toBe(405);

    const mismatchName = await app.fetch(
      mcpPost(
        {
          jsonrpc: "2.0",
          id: 6,
          method: "tools/call",
          params: { name: "profile_get", arguments: {}, _meta: MODERN_META },
        },
        {
          authorization: `Bearer ${readOnlyKey}`,
          "mcp-protocol-version": "2026-07-28",
          "mcp-method": "tools/call",
          "mcp-name": "profile_options",
        },
      ),
    );
    expect(mismatchName.status).toBe(400);

    const legacyHidden = await app.fetch(
      mcpPost(
        {
          jsonrpc: "2.0",
          id: 7,
          method: "tools/call",
          params: { name: "profile_update", arguments: { fullName: "Nope" } },
        },
        {
          authorization: `Bearer ${readOnlyKey}`,
          "mcp-protocol-version": "2025-11-25",
        },
      ),
    );
    expect(legacyHidden.status).toBe(403);

    const batchHidden = await app.fetch(
      mcpPost(
        [
          { jsonrpc: "2.0", id: 8, method: "tools/list", params: {} },
          {
            jsonrpc: "2.0",
            id: 9,
            method: "tools/call",
            params: { name: "profile_update", arguments: {} },
          },
        ],
        {
          authorization: `Bearer ${readOnlyKey}`,
          "mcp-protocol-version": "2025-11-25",
        },
      ),
    );
    expect(batchHidden.status).toBe(403);
  });

  test("[control:T31-MCP-ZONE] instruction context preserves baseCurrency when locale/timezone are null, formats date in User timezone, and enforces RLS", async () => {
    const dayIn = createToday({
      env: {},
      now: () => new Date("2026-11-25T00:30:00Z"),
      onIgnoredPin: () => {},
    });

    const withNullLocaleTz = resolveMcpInstructions(
      { locale: null, timezone: null, baseCurrency: "GBP" },
      dayIn,
    );
    expect(withNullLocaleTz).toContain("Space base currency: GBP.");
    expect(withNullLocaleTz).toContain("User locale: en-GB.");
    expect(withNullLocaleTz).toContain("User timezone: UTC.");
    expect(withNullLocaleTz).toContain("Today is 2026-11-25.");

    const withLosAngeles = resolveMcpInstructions(
      { locale: "en-US", timezone: "America/Los_Angeles", baseCurrency: "USD" },
      dayIn,
    );
    expect(withLosAngeles).toContain("Today is 2026-11-24.");
    expect(withLosAngeles).toContain("Space base currency: USD.");

    const crossSpace = await readMcpInstructionContext(db, {
      kind: "user",
      userId: OTHER_ID,
      spaceId: ownerSpaceId,
      aal: "aal1",
    });
    expect(crossSpace).toBeNull();
  });

  test("createApp mounts /mcp with default production MCP Tool Called telemetry sink", async () => {
    const prodApp = createApp({
      database: db,
      env: {
        INTERNAL_API_KEY: "test-internal-key",
        SUPABASE_JWKS_URL: jwksServer.jwksUrl,
        SUMDOOR_API_URL: "https://api.sumdoor.com",
        SUMDOOR_APP_URL: "https://app.sumdoor.com",
      },
      router: appRouter,
    });
    const infoSpy = spyOn(console, "info").mockImplementation(() => {});
    try {
      const res = await prodApp.fetch(
        mcpPost(
          {
            jsonrpc: "2.0",
            id: 20,
            method: "tools/call",
            params: { name: "profile_get", arguments: {}, _meta: MODERN_META },
          },
          {
            authorization: `Bearer ${readOnlyKey}`,
            "mcp-protocol-version": "2026-07-28",
            "mcp-method": "tools/call",
            "mcp-name": "profile_get",
          },
        ),
      );
      expect(res.status).toBe(200);
      const logRow = z.record(z.string(), z.unknown());
      const emitted = infoSpy.mock.calls.flatMap((call) => {
        try {
          const parsed = logRow.safeParse(JSON.parse(String(call[0] ?? "")));
          return parsed.success ? [parsed.data] : [];
        } catch {
          return [];
        }
      });
      const toolEvent = emitted.find((entry) => entry.event === "MCP Tool Called");
      expect(toolEvent).toMatchObject({
        level: "info",
        event: "MCP Tool Called",
        tool: "profile_get",
        authKind: "api_key",
        errored: false,
      });
      expect(typeof toolEvent?.durationMs).toBe("number");
      expect(Object.keys(toolEvent ?? {}).sort()).toEqual([
        "authKind",
        "durationMs",
        "errored",
        "event",
        "level",
        "tool",
      ]);
    } finally {
      infoSpy.mockRestore();
    }
  });
});
