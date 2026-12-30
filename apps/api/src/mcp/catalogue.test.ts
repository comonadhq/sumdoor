import { afterAll, beforeAll, expect, test } from "bun:test";

import { z } from "zod";

import {
  dataOf,
  type FourDoors,
  openFourDoors,
  type Person,
  readResource,
} from "../__tests__/four-doors";
import { openDatabase } from "../__tests__/harness";
import { asService } from "../api/roles";
import { insertRow, mintAccount } from "../services/ledger/__tests__/snapshot-fixture";

const db = openDatabase();
const calls: string[] = [];
let doors: FourDoors, owner: Person, other: Person, account: string, transaction: string;

beforeAll(async () => {
  doors = await openFourDoors(db, undefined, { onToolCalled: ({ tool }) => calls.push(tool) });
  owner = await doors.mintPerson("catalogue-owner", { homeCountry: "IE", baseCurrency: "EUR" });
  other = await doors.mintPerson("catalogue-other", { homeCountry: "CA", baseCurrency: "CAD" });
  const { spaceId } = owner;
  await asService(db, "read write", async (tx) => {
    account = await mintAccount(tx, spaceId, "EUR");
    transaction = await insertRow(tx, {
      spaceId,
      accountId: account,
      currency: "EUR",
      rawDescription: "Private synthetic purchase",
    });
  });
});

afterAll(async () => {
  await owner?.user.drop();
  await other?.user.drop();
  await doors?.close();
  await db.$client.end();
});

const read = (path: string) => ({ method: "resources/read", params: { uri: "sumdoor://" + path } });
const prompt = (name: string, args: Record<string, string> = {}) => ({
  method: "prompts/get",
  params: { name, arguments: args },
});

test("[control:S7-DENY] a hidden read refuses single requests and the whole batch before any tool runs", async () => {
  const limited = await doors.mintKey(owner, ["categories.read"]);
  const disabled = await doors.mintKey(
    owner,
    ["read"],
    [
      "profile_get",
      "accounts_get",
      "transactions_get",
      "reports_spending_by_category",
      "reports_net_worth",
      "reports_fees_and_interest",
    ],
  );
  for (const [request, requiredScope] of [
    [read("profile"), "profile.read"],
    [read("accounts/" + account), "accounts.read"],
    [read("transactions/" + transaction), "transactions.read"],
    [prompt("monthly_review"), "reports.read"],
    [prompt("net_worth_check"), "reports.read"],
    [read("reports/net-worth"), "reports.read"],
    [prompt("tax_year_pack"), "reports.read"],
  ] as const) {
    for (const [key, code] of [
      [limited, "SCOPE_REQUIRED"],
      [disabled, "FORBIDDEN"],
    ] as const) {
      calls.length = 0;
      for (const response of [
        await doors.rpc(key, request),
        await doors.rpc(key, { ...request, version: "2025-11-25" }),
        await doors.rpc(key, read("categories"), request),
      ]) {
        expect(response.status).toBe(403);
        const body = await response.json();
        expect(body).toEqual({
          code,
          requiredScope,
          error: expect.any(String),
          requestId: expect.any(String),
        });
        expect(calls).toEqual([]);
      }
    }
  }
});

test("[control:S7-SPACE] concurrent requests use the caller's profile and the same scoped data as each tool", async () => {
  const key = await doors.mintKey(owner, ["read"]);
  for (const bearer of [owner.jwt, key]) {
    for (const [path, procedure, input] of [
      ["profile", "profile.get", {}],
      ["categories", "categories.list", {}],
      ["reports/net-worth", "reports.netWorth", {}],
      ["accounts/" + account, "accounts.get", { id: account }],
      ["transactions/" + transaction, "transactions.get", { id: transaction }],
    ] as const) {
      const actual = await readResource(doors, bearer, "sumdoor://" + path);
      expect(actual).toEqual(dataOf(await doors.call("mcp", { bearer, procedure, input })));
    }
  }
  const profile = (bearer: string) => readResource(doors, bearer, "sumdoor://profile");
  expect(await Promise.all([profile(key), profile(other.jwt), profile(owner.jwt)])).toMatchObject([
    { id: owner.user.id },
    { id: other.user.id },
    { id: owner.user.id },
  ]);
  for (const [kind, id] of [
    ["accounts", account],
    ["transactions", transaction],
  ] as const) {
    for (const value of [
      id,
      crypto.randomUUID(),
      "not-an-id",
      "Snapshot%20EUR",
      id + "?space=other",
    ]) {
      calls.length = 0;
      const uri = "sumdoor://" + kind + "/" + value;
      const response = await doors.resource(other.jwt, "resources/read", uri);
      expect(response).toMatchObject({ error: { code: -32602, data: { uri } } });
      expect(response).not.toHaveProperty("result");
      expect(JSON.stringify(response)).not.toMatch(
        /Private synthetic|Snapshot EUR|postgres|SQLSTATE/i,
      );
      if (!z.guid().safeParse(value).success) expect(calls).toEqual([]);
    }
  }
});

test("[control:S7-LIST] full, restricted and empty tool sets advertise exactly the available resources and prompts", async () => {
  const restricted = await doors.mintKey(
    owner,
    ["profile.read", "accounts.read", "categories.read", "reports.read"],
    [
      "accounts_get",
      "profile_get",
      "reports_spending_by_category",
      "reports_net_worth",
      "reports_sankey",
    ],
  );
  const empty = await doors.mintKey(owner, ["categories.read"], ["categories_list"]);
  const discover = async (key: string, method: string) => (await doors.rpc(key, { method })).json();
  const templates = z.object({
    result: z.object({ resourceTemplates: z.array(z.object({ uriTemplate: z.string() })) }),
  });
  const list = z.object({
    result: z.object({ resources: z.array(z.object({ uri: z.string() })) }),
  });
  const prompts = z.object({
    result: z.object({ prompts: z.array(z.object({ name: z.string() })) }),
  });
  const reader = await doors.mintKey(owner, [
    "profile.read",
    "categories.read",
    "accounts.read",
    "transactions.read",
    "merchants.read",
    "reports.read",
  ]);
  for (const key of [reader, restricted]) {
    const full = key === reader;
    const caps = await discover(key, "server/discover");
    expect(caps).toHaveProperty("result.capabilities.resources.listChanged", false);
    expect(caps).toHaveProperty("result.capabilities.prompts.listChanged", false);
    const patterns = templates.parse(await discover(key, "resources/templates/list")).result
      .resourceTemplates;
    expect(patterns.map((t) => t.uriTemplate).sort()).toEqual(
      full
        ? [
            "sumdoor://accounts/{id}",
            "sumdoor://merchants/{id}",
            "sumdoor://reports/{type}",
            "sumdoor://transactions/{id}",
          ]
        : ["sumdoor://reports/{type}"],
    );
    const uris = list
      .parse(await discover(key, "resources/list"))
      .result.resources.map((r) => r.uri);
    expect(uris).toContain("sumdoor://categories");
    expect(uris.includes("sumdoor://profile")).toBe(full);
    expect(uris.includes("sumdoor://reports/sankey")).toBe(full);
    expect(uris.includes("sumdoor://reports/net-worth")).toBe(full);
    expect(uris.includes("sumdoor://reports/spending-by-category")).toBe(full);
    const names = prompts
      .parse(await discover(key, "prompts/list"))
      .result.prompts.map((p) => p.name);
    const tools = z
      .object({ result: z.object({ tools: z.array(z.object({ name: z.string() })) }) })
      .parse(await discover(key, "tools/list"))
      .result.tools.map((t) => t.name);
    const expected = full
      ? ["monthly_review", "net_worth_check", "tax_year_pack", "where_did_my_money_go"]
      : ["tax_year_pack"];
    if (tools.includes("duplicates_find")) expected.push("duplicate_cleanup");
    if (tools.includes("reconcile_status")) expected.push("reconcile_statement");
    expect(names.sort()).toEqual(expected.sort());
  }
  const discovery = await discover(empty, "server/discover");
  for (const name of ["tools", "resources", "prompts"])
    expect(discovery).not.toHaveProperty("result.capabilities." + name);
  for (const method of [
    "tools/list",
    "prompts/list",
    "resources/list",
    "resources/templates/list",
  ]) {
    expect(await discover(empty, method)).toMatchObject({ error: { code: -32601 } });
  }
  expect(await doors.resource(empty, "resources/read", "sumdoor://categories")).toMatchObject({
    code: "FORBIDDEN",
    requiredScope: "categories.read",
  });
});

test("[control:S7-ARGS] prompts execute only the declared reads with validated arguments", async () => {
  const key = await doors.mintKey(owner, ["reports.read"]);
  const period = { from: "2025-04-01", to: "2026-03-31" };
  for (const [request, expected] of [
    [
      prompt("monthly_review", { from: "2026-03-01", basis: "cash" }),
      ["reports_cash_flow", "reports_spending_by_category"],
    ],
    [prompt("tax_year_pack", period), ["reports_cash_flow", "reports_fees_and_interest"]],
    [prompt("net_worth_check"), ["reports_net_worth"]],
  ] as const) {
    calls.length = 0;
    const response = await doors.rpc(key, request);
    const result = z
      .object({
        result: z.object({
          messages: z.tuple([
            z.object({ role: z.literal("user"), content: z.object({ text: z.string() }) }),
          ]),
        }),
      })
      .parse(await response.json());
    const text = result.result.messages[0].content.text;
    expect(calls).toEqual([...expected]);
    for (const name of expected) expect(text).toContain(name);
    expect(text).not.toContain("Private synthetic purchase");
    if (request.params.name === "tax_year_pack") expect(text).toContain(period.from);
  }
  for (const request of [
    prompt("monthly_review", { from: "not-a-date" }),
    prompt("tax_year_pack", { from: period.to, to: period.from }),
    prompt("net_worth_check", { spaceId: other.spaceId }),
  ]) {
    calls.length = 0;
    expect(await (await doors.rpc(key, request)).json()).toMatchObject({ error: { code: -32602 } });
    expect(calls).toEqual([]);
  }
});
