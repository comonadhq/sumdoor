import { afterAll, beforeAll, expect, setSystemTime, test } from "bun:test";

import { sql } from "drizzle-orm";
import { z } from "zod";

import { dashboardReads } from "../__tests__/dashboard-readback";
import {
  dataOf,
  DOORS,
  type FourDoors,
  openFourDoors,
  type Person,
  readResource,
  refusalOf,
} from "../__tests__/four-doors";
import { ADMIN_ID, openDatabase, OTHER_ID, serveJwks, withPinnedDay } from "../__tests__/harness";
import { asService } from "../api/roles";
import { insertRow, mintAccount } from "../services/ledger/__tests__/snapshot-fixture";

const db = openDatabase();
const calls: string[] = [];
let doors: FourDoors, owner: Person, reader: string, denied: string, disabled: string;
const reports = [
  ["sankey", "sankey"],
  ["cashFlow", "cash-flow"],
  ["spendingByCategory", "spending-by-category"],
  ["fixedVsVariable", "fixed-vs-variable"],
  ["savingsRate", "savings-rate"],
  ["feesAndInterest", "fees-and-interest"],
] as const;
const promptName = "where_did_my_money_go";
const march = { from: "2026-03-01", to: "2026-03-31" };
const prompt = (args: Record<string, string>) => ({
  method: "prompts/get",
  params: { name: promptName, arguments: args },
});
const resource = (type: string) => ({
  method: "resources/read",
  params: { uri: "sumdoor://reports/" + type },
});
const tool = (name: string) => ({ method: "tools/call", params: { name, arguments: {} } });
const promptResult = z.object({
  result: z.object({
    messages: z.tuple([
      z.object({ content: z.object({ type: z.literal("text"), text: z.string() }) }),
    ]),
  }),
});
function promptText(value: unknown) {
  return promptResult.parse(value).result.messages[0].content.text;
}

beforeAll(async () => {
  doors = await openFourDoors(db, undefined, { onToolCalled: ({ tool }) => calls.push(tool) });
  owner = await doors.mintPerson("money-flow", { homeCountry: "GB", baseCurrency: "GBP" });
  reader = await doors.mintKey(owner, ["reports.read"]);
  denied = await doors.mintKey(owner, ["transactions.read"]);
  disabled = await doors.mintKey(
    owner,
    ["reports.read"],
    ["reports_sankey", "reports_fees_and_interest"],
  );
  const { spaceId } = owner;
  await asService(db, "read write", async (tx) => {
    const accountId = await mintAccount(tx, spaceId, "GBP");
    await tx.execute(
      sql`update public.accounts set history_complete_from='2026-01-01' where id=${accountId}`,
    );
    for (const [bookedDate, amountMinor, flowType] of [
      ["2026-03-03", 1240289, "income"],
      ["2026-03-09", -210842, "essential_regular"],
      ["2026-03-19", -1538413, "discretionary_irregular"],
      ["2026-03-20", -7635, "savings_investment"],
      ["2026-04-01", -113, "fees_interest"],
      ["2026-04-02", -500, "discretionary_irregular"],
    ] as const) {
      await insertRow(tx, {
        spaceId,
        accountId,
        bookedDate,
        amountMinor,
        flowType,
        currency: "GBP",
        rawDescription: "Private synthetic purchase",
        ...(bookedDate === "2026-04-02"
          ? {}
          : {
              baseAmountMinor: amountMinor,
              baseCurrency: "GBP",
              fxRate: "1.0000000000",
              fxRateDate: bookedDate,
            }),
      });
    }
  });
});
afterAll(async () => {
  await owner?.user.drop();
  await doors?.close();
  await db.$client.end();
});

test("[control:S6-DOORS] six reports agree on all four Doors for calendar and custom periods", async () => {
  const read = dashboardReads(doors, owner.jwt);
  for (const basis of ["accrual", "cash"]) {
    for (const period of [march, { from: "2026-03-04", to: "2026-03-16" }]) {
      const input =
        period === march ? { basis, period: "month", from: march.from } : { basis, ...period };
      const full = period === march;
      const context = {
        period,
        basis,
        baseCurrency: { code: "GBP", exponent: 2 },
        coverage: { status: "complete", countedRows: full ? 4 : 1 },
      };
      for (const [name] of reports) {
        const result = await read("reports." + name, input);
        const summary = {
          sankey: { sourcesMinor: full ? 1756890 : 210842, sinksMinor: full ? 1756890 : 210842 },
          ["cashFlow"]: { incomeMinor: full ? 1240289 : 0, netMinor: full ? -508966 : -210842 },
          spendingByCategory: { spendMinor: full ? 1749255 : 210842 },
          fixedVsVariable: {
            fixedMinor: 210842,
            variableMinor: full ? 1538413 : 0,
            feesAndInterestMinor: 0,
          },
          savingsRate: {
            numeratorMinor: full ? -508966 : -210842,
            denominatorMinor: full ? 1240289 : 0,
            rateState: full ? "ready" : "not_available",
          },
          feesAndInterest: { feesAndInterestMinor: 0, impliedFxCostMinor: 0 },
        }[name];
        const expected = { state: "ready", data: { ...context, summary } };
        expect(result).toMatchObject(
          name === "cashFlow" || name === "spendingByCategory" ? { current: expected } : expected,
        );
        expect(JSON.stringify(result)).not.toMatch(
          /transactionIds|unavailableSplitIds|Private synthetic/,
        );
      }
    }
  }
}, 30000);

test("[control:S6-PROMPT] Where did my money go in March? The prompt, resource and CLI match the Flow query", async () => {
  await withPinnedDay("2026-04-30", async () => {
    const read = dashboardReads(doors, reader);
    const graph = await read("reports.sankey", {
      period: "month",
      from: march.from,
      basis: "accrual",
    });
    const cli = await doors.cli(reader, ["reports", "sankey", "--json"]);
    expect(cli.exitCode).toBe(0);
    expect(JSON.parse(cli.stdout)).toEqual(graph);
    for (const [name, type] of reports)
      expect(await readResource(doors, reader, "sumdoor://reports/" + type)).toEqual(
        await read("reports." + name, {}),
      );
    const text = promptText(
      await (await doors.rpc(reader, prompt({ period: "last month" }))).json(),
    );
    expect(JSON.parse(text.slice(text.indexOf("{")))).toEqual(graph);
  });
}, 30000);

test("[control:S6-ZONE] last month follows the User across a UTC month boundary", async () => {
  dataOf(
    await doors.call("trpc", {
      bearer: owner.jwt,
      procedure: "profile.update",
      input: { timezone: "Pacific/Kiritimati" },
    }),
  );
  const pin = process.env.SUMDOOR_TODAY;
  delete process.env.SUMDOOR_TODAY;
  setSystemTime(new Date("2026-03-31T23:30:00Z"));
  try {
    const text = promptText(
      await (await doors.rpc(reader, prompt({ period: "last month", basis: "cash" }))).json(),
    );
    expect(JSON.parse(text.slice(text.indexOf("{")))).toMatchObject({
      state: "ready",
      data: { period: march, basis: "cash", summary: { spendMinor: 1749255 } },
    });
  } finally {
    setSystemTime();
    if (pin !== undefined) process.env.SUMDOOR_TODAY = pin;
  }
});

test("[control:S6-PREFLIGHT] hidden tool, prompt and resource calls stop the entire batch before execution", async () => {
  const mixed = await doors.mintKey(owner, ["transactions.read"], ["reports_sankey"]);
  for (const [key, code] of [
    [denied, "SCOPE_REQUIRED"],
    [disabled, "FORBIDDEN"],
    [mixed, "FORBIDDEN"],
  ] as const) {
    for (const request of [tool("reports_sankey"), prompt({}), resource("sankey")]) {
      for (const batch of [false, true]) {
        calls.length = 0;
        const response = batch
          ? await doors.rpc(key, resource("cash-flow"), request)
          : await doors.rpc(key, request);
        expect(response.status).toBe(403);
        const body = await response.json();
        expect(body).toMatchObject(
          code === "FORBIDDEN" ? { code } : { code, requiredScope: "reports.read" },
        );
        if (code === "FORBIDDEN" && request.method === "tools/call")
          expect(body).not.toHaveProperty("requiredScope");
        else expect(body).toHaveProperty("requiredScope", "reports.read");
        expect(calls).toEqual([]);
      }
    }
  }
  for (const request of [resource("fees-and-interest"), tool("reports_fees_and_interest")]) {
    expect((await doors.rpc(disabled, request)).status).toBe(403);
  }
  expect((await doors.rpc(disabled, resource("cash-flow"))).status).toBe(200);
  expect(calls).toEqual(["reports_cash_flow"]);
});

const discovery = [
  { method: "tools/list" },
  { method: "prompts/list" },
  { method: "resources/list" },
  { method: "resources/templates/list" },
] as const;

async function batchResults(response: Response) {
  expect(response.status).toBe(200);
  const text = await response.text();
  const parsed: unknown = response.headers.get("content-type")?.includes("event-stream")
    ? text
        .split("\n")
        .filter((line) => line.startsWith("data:") && line.slice(5).trim())
        .map((line) => JSON.parse(line.slice(5)))
    : JSON.parse(text);
  return z
    .array(z.looseObject({ id: z.int() }))
    .parse(parsed)
    .sort((a, b) => a.id - b.id);
}

const named = z.object({ name: z.string() });
function checkDiscovery(
  [tools, prompts, resources, templates]: unknown[],
  visible: readonly string[],
) {
  const toolsList = z
    .object({ result: z.object({ tools: named.array() }) })
    .parse(tools)
    .result.tools.map((t) => t.name);
  const uris = z
    .object({ result: z.object({ resources: z.object({ uri: z.string() }).array() }) })
    .parse(resources)
    .result.resources.map((r) => r.uri)
    .filter((uri) => uri.startsWith("sumdoor://reports/"));
  const patterns = z
    .object({
      result: z.object({ resourceTemplates: z.object({ uriTemplate: z.string() }).array() }),
    })
    .parse(templates)
    .result.resourceTemplates.map((t) => t.uriTemplate);
  for (const [, slug] of reports)
    expect(toolsList.includes("reports_" + slug.replaceAll("-", "_"))).toBe(visible.includes(slug));
  const reportTypes = toolsList.includes("reports_net_worth") ? [...visible, "net-worth"] : visible;
  expect(uris.sort()).toEqual(reportTypes.map((s) => "sumdoor://reports/" + s).sort());
  expect(patterns.includes("sumdoor://reports/{type}")).toBe(visible.length > 0);
  const names: string[] = z
    .union([
      z
        .object({ result: z.object({ prompts: named.array() }) })
        .transform(({ result }) => result.prompts.map((p) => p.name)),
      z.object({ error: z.object({ code: z.literal(-32601) }) }).transform(() => []),
    ])
    .parse(prompts);
  expect(names.includes(promptName)).toBe(visible.includes("sankey"));
  expect(names.includes("monthly_review")).toBe(
    visible.includes("cash-flow") && visible.includes("spending-by-category"),
  );
  expect(names.includes("net_worth_check")).toBe(toolsList.includes("reports_net_worth"));
  expect(names.includes("tax_year_pack")).toBe(
    visible.includes("cash-flow") && visible.includes("fees-and-interest"),
  );
}
const direct = [tool("reports_sankey"), prompt({}), resource("sankey")] as const;
function readResults([a, b, c]: unknown[]) {
  const text = z.object({ text: z.string() });
  const toolText = z.object({ result: z.object({ content: z.tuple([text]) }) }).parse(a).result
    .content[0].text;
  const promptBody = promptText(b);
  const resourceText = z.object({ result: z.object({ contents: z.tuple([text]) }) }).parse(c).result
    .contents[0].text;
  expect(promptBody.slice(promptBody.indexOf("{"))).toBe(toolText);
  expect(resourceText).toBe(toolText);
  return toolText;
}

test("[control:S6-PERSONAS] discovery and direct calls in single and batch requests preserve each Space", async () => {
  const jwks = await serveJwks();
  const others = await openFourDoors(db, undefined, {}, jwks.supabaseUrl);
  const all = reports.map(([, slug]) => slug);
  try {
    await withPinnedDay("2026-04-30", async () => {
      for (const [client, bearer, visible, own] of [
        [doors, owner.jwt, all, true],
        [doors, reader, all, true],
        [others, await jwks.sign(OTHER_ID, "aal2"), all, false],
        [others, await jwks.sign(ADMIN_ID, "aal2"), all, false],
        [doors, denied, [], true],
        [doors, disabled, all.filter((s) => s !== "sankey" && s !== "fees-and-interest"), true],
      ] as const) {
        const single = async (request: Parameters<FourDoors["rpc"]>[1]) =>
          (await client.rpc(bearer, request)).json();
        checkDiscovery(await Promise.all(discovery.map(single)), visible);
        checkDiscovery(await batchResults(await client.rpc(bearer, ...discovery)), visible);
        if (!visible.some((slug) => slug === "sankey")) continue;
        const graph = readResults(await Promise.all(direct.map(single)));
        expect(readResults(await batchResults(await client.rpc(bearer, ...direct)))).toBe(graph);
        expect(graph.includes("1756890")).toBe(own);
        if (!own) {
          expect(graph).not.toMatch(/1240289|1749255|1538413/);
          for (const [name] of reports) {
            const other = await dashboardReads(client, bearer)("reports." + name, {});
            expect(JSON.stringify(other)).not.toMatch(/1240289|1749255|1538413|210842|508966/);
          }
        }
      }
    });
  } finally {
    await others.close();
    jwks.stop();
  }
}, 30000);

test("[control:S6-GAPS] partial coverage precedes amounts and missing FX never becomes a zero", async () => {
  const period = { from: "2026-04-01", to: "2026-04-02", basis: "cash" };
  const token = await doors.mintKey(owner, ["reports.read"]);
  const read = dashboardReads(doors, token);
  const text = promptText(await (await doors.rpc(token, prompt(period))).json());
  expect(text).toStartWith("partial: missing_rate");
  expect(JSON.parse(text.slice(text.indexOf("{")))).toEqual(await read("reports.sankey", period));
  for (const [name] of reports.slice(3)) {
    const procedure = "reports." + name;
    expect(await read(procedure, period)).toMatchObject({
      state: "partial",
      reason: "missing_rate",
      data: { coverage: { countedRows: 1, omittedRows: 1 }, basis: "cash" },
    });
    const unavailable = await read(procedure, { ...period, from: period.to });
    expect(unavailable).toMatchObject({
      state: "not_available",
      reason: "missing_rate",
      basis: "cash",
    });
    expect(unavailable).not.toHaveProperty("data");
    for (const door of DOORS) {
      expect(
        refusalOf(await doors.call(door, { procedure, bearer: denied, input: period })),
      ).toMatchObject({ code: "SCOPE_REQUIRED", requiredScope: "reports.read" });
      for (const input of [{ basis: "other" }, { from: period.to, to: period.from }]) {
        expect(
          refusalOf(await doors.call(door, { procedure, bearer: token, input })),
        ).toMatchObject({ code: "BAD_REQUEST" });
      }
    }
  }
}, 30000);

test("[control:S6-INVALID] unknown arguments and invalid report URIs never run a tool", async () => {
  for (const request of [
    prompt({ unknown: "argument" }),
    prompt({ drill: "private" }),
    prompt({ period: "last month", from: march.from }),
    resource("unknown"),
    resource("sankey?spaceId=invalid"),
  ]) {
    calls.length = 0;
    const response = await doors.rpc(reader, request);
    expect(await response.json()).toMatchObject({ error: { code: -32602 } });
    expect(calls).toEqual([]);
  }
});
