import { expect, test } from "bun:test";

import { z } from "zod";

import { openFourDoors } from "../__tests__/four-doors";
import { openDatabase } from "../__tests__/harness";
import { facts, row } from "../services/insights/__tests__/report-fixture";
import { FLOW_QUERY, FLOW_READ } from "../services/insights/reports";
import { buildSankey, SANKEY } from "../services/insights/sankey";
import { router, spaceProcedure } from "../trpc/init";
import { reportsRouter } from "../trpc/routers/reports";
import { MAX_LIST_RESPONSE_CHARS, truncateListResponse } from "./limits";

function fixture(
  count: number,
  merchantsPerCategory: number,
  name: string,
  sources = 1,
  sourceName?: string,
) {
  const categories: { id: string; name: string }[] = Array.from({ length: count }, (_, i) => ({
    id: crypto.randomUUID(),
    name: name + i,
  }));
  const merchants = Array.from({ length: count * merchantsPerCategory }, (_, i) => ({
    id: crypto.randomUUID(),
    name: name + i,
  }));
  const rows = Array.from({ length: sources }, (_, i) =>
    row("salary" + i, 100000, { categoryId: crypto.randomUUID() }),
  );
  for (const { id: categoryId } of categories) {
    for (let n = 0; n < merchantsPerCategory; n++) {
      const merchant = merchants[rows.length - sources];
      if (!merchant) throw new Error("Missing Merchant");
      rows.push(row(merchant.id, -(100 - n), { categoryId, merchantId: merchant.id }));
    }
  }
  const sourceId = rows[0]?.categoryId;
  if (sourceName && sourceId) categories.push({ id: sourceId, name: sourceName });
  const report = buildSankey(facts(rows));
  const links = report.links.map(({ source, target, amountMinor }) => ({
    source,
    target,
    amountMinor,
    drill: "a".repeat(64),
  }));
  const data = {
    ...report,
    links,
    categories,
    merchants,
    coverage: { ...report.coverage, status: "partial", reasons: ["history_shallow"] },
  };
  return FLOW_READ.parse({ state: "partial", reason: "history_shallow", data });
}

const reduced = z.object({
  state: z.literal("partial"),
  reason: z.literal("history_shallow"),
  meta: z.object({ truncated: z.literal(true) }),
  data: z.object({
    nodes: SANKEY.report.shape.nodes,
    links: z.array(
      z.object({
        source: z.string(),
        target: z.string(),
        amountMinor: z.int().positive(),
        drill: z.string().optional(),
      }),
    ),
    merchants: z.array(z.object({ id: z.guid() })),
    categories: z.array(z.object({ id: z.guid() })),
    summary: SANKEY.report.shape.summary,
  }),
});

function check(input: ReturnType<typeof fixture>, max = MAX_LIST_RESPONSE_CHARS) {
  if (input.state !== "partial") throw new Error("Expected partial report");
  const before = JSON.stringify(input);
  const output = truncateListResponse(input, max);
  expect(JSON.stringify(input)).toBe(before);
  expect(truncateListResponse(input, max)).toEqual(output);
  expect(JSON.stringify(output).length).toBeLessThanOrEqual(max);
  expect(Buffer.byteLength(JSON.stringify(output))).toBeLessThanOrEqual(max);
  const { coverage, summary, period, basis, baseCurrency, impliedFxCostMinor } = input.data;
  expect(output).toMatchObject({
    data: { coverage, summary, period, basis, baseCurrency, impliedFxCostMinor },
  });
  const { data } = reduced.parse(output);
  const links = data.links.map(({ source, target, amountMinor }) => ({
    source,
    target,
    amountMinor,
    transactionIds: ["test"],
  }));
  expect(
    SANKEY.props.safeParse({ nodes: data.nodes, links, period, basis, partial: true, mask: false })
      .success,
  ).toBe(true);
  expect(
    data.nodes.filter((n) => n.column === "source").reduce((s, n) => s + n.amountMinor, 0),
  ).toBe(summary?.sinksMinor ?? -1);
  for (const edge of data.links)
    if (edge.target.endsWith(":other")) expect(edge.drill).toBeUndefined();
  return data;
}

test("[control:S6-FOLD] oversized Merchant tails combine within their own Category", () => {
  const input = fixture(6, 3, "東京".repeat(210));
  expect(JSON.stringify(input).length).toBeLessThan(MAX_LIST_RESPONSE_CHARS);
  expect(Buffer.byteLength(JSON.stringify(input))).toBeGreaterThan(MAX_LIST_RESPONSE_CHARS);
  const graph = check(input);
  expect(graph.categories).toHaveLength(6);
  expect(graph.merchants.length).toBeLessThan(18);
  const other = graph.nodes.filter((n) => n.column === "merchant" && n.id.endsWith(":other"));
  expect(other).toHaveLength(6);
  expect(other.map((n) => n.amountMinor)).toEqual(Array(6).fill(197));
});
test("[control:S6-CATEGORIES] Category tails combine per band with conserved totals", () => {
  const input = fixture(140, 2, "Large");
  const graph = check(input);
  const other = graph.nodes.find((n) => n.id === "category:discretionary_irregular:other");
  expect(other?.amountMinor).toBe(199 * (140 - graph.categories.length));
  expect(graph.categories.length).toBeLessThan(140);
});
test("[control:S6-SUMMARY] reduce to sources and bands or refuse without slicing either list", () => {
  const input = fixture(1, 1, "東京", 1, "東京".repeat(5000));
  expect(check(input).nodes.map((n) => n.column)).toEqual(["source", "band", "band"]);
  expect(() => truncateListResponse(input, 300)).toThrow();
  expect(() => truncateListResponse(fixture(1, 1, "東京", 150))).toThrow();
});

test("[control:S6-WIRE] the tool, prompt and resource bound each graph after sanitization and refuse excess sources", async () => {
  const db = openDatabase();
  const auth = await openFourDoors(db);
  const owner = await auth.mintPerson("large-report", { homeCountry: "GB", baseCurrency: "GBP" });
  const scenarios = [
    fixture(6, 3, "東京".repeat(210)),
    fixture(140, 2, "東京"),
    fixture(1, 1, "東京", 1, "東京".repeat(5000)),
  ];
  const refused = fixture(1, 1, "東京", 150);
  let report = refused;
  const spaces: string[] = [];
  const sankey = spaceProcedure
    .meta(reportsRouter.sankey._def.meta ?? {})
    .input(FLOW_QUERY.default({}))
    .output(FLOW_READ)
    .query(({ ctx }) => {
      spaces.push(ctx.principal.spaceId);
      return report;
    });
  const doors = await openFourDoors(db, router({ reports: router({ sankey }) }));
  const requests = [
    { method: "tools/call", params: { name: "reports_sankey", arguments: {} } },
    { method: "prompts/get", params: { name: "where_did_my_money_go", arguments: {} } },
    { method: "resources/read", params: { uri: "sumdoor://reports/sankey" } },
  ] as const;
  try {
    const reader = await auth.mintKey(owner, ["reports.read"]);
    const disabled = await auth.mintKey(owner, ["reports.read"], ["reports_sankey"]);
    const denied = await auth.mintKey(owner, ["transactions.read"]);
    for (const token of [disabled, denied]) {
      for (const request of requests) {
        expect((await doors.rpc(token, request)).status).toBe(403);
        expect((await doors.rpc(token, { method: "tools/list" }, request)).status).toBe(403);
      }
    }
    expect(spaces).toEqual([]);
    for (const example of scenarios) {
      report = example;
      const expected = truncateListResponse(example);
      for (const request of requests) {
        const response = await doors.rpc(reader, request);
        expect(response.status).toBe(200);
        const body = await response.text();
        expect(body.length).toBeLessThanOrEqual(MAX_LIST_RESPONSE_CHARS);
        expect(Buffer.byteLength(body)).toBeLessThanOrEqual(MAX_LIST_RESPONSE_CHARS);
        const content = z.object({ text: z.string() });
        const results = z.union([
          z.object({ content: z.tuple([content]) }).transform((r) => r.content[0].text),
          z
            .object({ messages: z.tuple([z.object({ content })]) })
            .transform((r) => r.messages[0].content.text),
          z.object({ contents: z.tuple([content]) }).transform((r) => r.contents[0].text),
        ]);
        const text = z.object({ result: results }).parse(JSON.parse(body)).result;
        expect(JSON.parse(text.slice(text.indexOf("{")))).toEqual(expected);
      }
    }
    report = refused;
    for (const request of requests) {
      const answer = await (await doors.rpc(reader, request)).json();
      if (request.method === "tools/call") {
        expect(answer).toMatchObject({ result: { isError: true } });
        expect(JSON.stringify(answer)).toContain("report_too_large");
      } else expect(answer).toMatchObject({ error: { code: -32602 } });
      expect(JSON.stringify(answer)).not.toContain("sourcesMinor");
    }
    expect(spaces).toEqual(Array((scenarios.length + 1) * requests.length).fill(owner.spaceId));
  } finally {
    await owner.user.drop();
    await doors.close();
    await auth.close();
    await db.$client.end();
  }
}, 30000);
