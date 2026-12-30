import { deepStrictEqual } from "node:assert";

import { sql } from "drizzle-orm";
import { z } from "zod";

import { RULES_RESULT } from "../services/enrichment/rule-contract";
import { FLOW_READ } from "../services/insights/reports";
import { createJobDispatcher } from "../services/jobs/dispatch";
import { callInline } from "../services/jobs/dispatcher-of";
import { TRANSACTIONS_READ } from "../services/ledger/transactions";
import { SUGGESTIONS } from "../services/ledger/transfer-reads";
import { dataOf, DOORS, type FourDoors, openFourDoors, refusalOf } from "./four-doors";
import { asServiceRole, DATABASE_URL, loginAs, openDatabase, OWNER_ID, spaceIdOf } from "./harness";

const request = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("flow"), userId: z.uuid(), basis: z.enum(["cash", "accrual"]) }),
  z.object({ kind: z.literal("csv"), userId: z.uuid(), basis: z.enum(["cash", "accrual"]) }),
  z.object({ kind: z.literal("fares"), runId: z.uuid() }),
  z.object({ kind: z.literal("replay"), userId: z.uuid(), ids: z.array(z.uuid()).nonempty() }),
]);

export function dashboardReads(doors: FourDoors, bearer: string) {
  return async (procedure: string, input: Record<string, unknown>) => {
    const results = await Promise.all(
      DOORS.map(async (door) => dataOf(await doors.call(door, { bearer, procedure, input }))),
    );
    const [first, ...others] = results;
    for (const result of others) deepStrictEqual(result, first, procedure);
    return first;
  };
}

if (import.meta.main) {
  const input = request.parse(JSON.parse(process.argv[2] ?? ""));
  const { PORT } = z.object({ PORT: z.coerce.number().int().positive() }).parse(process.env);
  if (!["localhost", "127.0.0.1"].includes(new URL(DATABASE_URL).hostname))
    throw new Error("Expected a local lane");

  const database = openDatabase(loginAs("sumdoor_api", "sumdoor_api"));
  const doors = await openFourDoors(database, undefined, {
    server: new URL(`http://localhost:${PORT}`),
  });
  const keyId = crypto.randomUUID();
  const deniedId = crypto.randomUUID();
  const token = () => "sumdoor_pat_" + crypto.randomUUID().replaceAll("-", "");
  const bearer = token();

  const read = dashboardReads(doors, bearer);

  try {
    const userId = input.kind === "fares" ? OWNER_ID : input.userId;
    const spaceId = await spaceIdOf(database, userId);
    const createKey = (id: string, value: string, scopes: string[]) =>
      asServiceRole(
        database,
        sql`insert into private.api_keys(id,space_id,user_id,name,hash,hint,scopes)
    values (${id},${spaceId},${userId},'Read back',encode(sha256(convert_to(${value},'UTF8')),'hex'),
      ${value.slice(-4)},array[${sql.join(
        scopes.map((scope) => sql`${scope}`),
        sql`,`,
      )}])`,
      );
    await createKey(
      keyId,
      bearer,
      input.kind === "flow" || input.kind === "csv"
        ? ["reports.read"]
        : ["transactions.read", "transfers.read", "rules.read"],
    );
    if (input.kind === "flow") {
      const report = FLOW_READ.parse(
        await read("reports.sankey", { from: "2026-09-01", to: "2026-09-30", basis: input.basis }),
      );
      if (report.state !== "ready") throw new Error("Expected a complete flow");
      console.log(JSON.stringify(report.data));
    } else if (input.kind === "csv") {
      const period = { period: "month", from: "2026-10-01", basis: input.basis };
      const reports = [
        "sankey",
        "cashFlow",
        "spendingByCategory",
        "fixedVsVariable",
        "savingsRate",
        "feesAndInterest",
      ];
      const results: Record<string, unknown> = {};
      for (const name of reports) results[name] = await read("reports." + name, period);
      const limited = token();
      await createKey(deniedId, limited, ["transactions.read"]);
      for (const door of DOORS) {
        const denied = await doors.call(door, {
          bearer: limited,
          procedure: "reports.sankey",
          input: period,
        });
        deepStrictEqual(refusalOf(denied).code, "SCOPE_REQUIRED", door);
      }
      console.log(JSON.stringify(results));
    } else if (input.kind === "fares") {
      const { run } = RULES_RESULT.parse(await read("rules.list", { runId: input.runId }));
      if (run?.status !== "completed" || run.id !== input.runId)
        throw new Error("Expected completed Rule run");
      deepStrictEqual(run.appliedIds.length, 212);
      deepStrictEqual(
        run.skipped.map((row) => row.reason),
        ["locked", "held"],
      );
      console.log(JSON.stringify([...run.appliedIds, ...run.skipped.map((row) => row.id)]));
    } else {
      const dispatcher = createJobDispatcher({
        database,
        env: {},
        callApi: (procedure, payload) => callInline(database, procedure, payload),
      });
      for (const transactionId of input.ids) {
        const receipt = await dispatcher.dispatchNow("ledger.detect_transfers", {
          spaceId,
          transactionId,
        });
        deepStrictEqual(receipt.mode, "inline");
      }
      const review = SUGGESTIONS.parse(await read("transfers.suggestions", {}));
      deepStrictEqual(review.items, []);
      const rows = TRANSACTIONS_READ.parse(
        await read("transactions.search", { query: "Reserve deposit", transfer: false }),
      );
      if (rows.state === "empty") throw new Error("Expected unlinked Transactions");
      console.log(JSON.stringify(rows.data.items.map((row) => row.id)));
    }
  } finally {
    try {
      await asServiceRole(
        database,
        sql`delete from private.api_keys where id in (${keyId},${deniedId})`,
      );
    } finally {
      await Promise.all([doors.close(), database.$client.end()]);
    }
  }
}
