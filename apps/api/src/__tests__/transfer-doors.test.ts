import { afterAll, beforeAll, expect, test } from "bun:test";

import {
  accounts,
  activities,
  exports as jobs,
  rejectedTransfers,
  ruleRuns,
  rules,
  transactions,
  transfers,
  transferSuggestions,
} from "@sumdoor/db/schema";
import { inRole } from "@sumdoor/db/test/roles";
import { TRANSFER_KINDS, type TransferKind } from "@sumdoor/db/vocabularies";
import { orderedIds } from "@sumdoor/ledger/candidates";
import { eq } from "drizzle-orm";
import { z } from "zod";

import { asService } from "../api/roles";
import { snapshotDocument } from "../rest/openapi-snapshot";
import { RULE, RULE_PREVIEW_RESULT } from "../services/enrichment/rule-contract";
import { insertRow } from "../services/ledger/__tests__/snapshot-fixture";
import { TRANSACTIONS_READ } from "../services/ledger/transactions";
import { confirmPair, LINKED } from "../services/ledger/transfer-actions";
import { listTransfers, readSuggestions, TRANSFER_PAGE } from "../services/ledger/transfer-reads";
import { setTransferFees } from "../services/ledger/transfers";
import { dashboardReads } from "./dashboard-readback";
import { dataOf, DOORS, type FourDoors, openFourDoors, refusalOf } from "./four-doors";
import { ADMIN_ID, openDatabase, OTHER_ID, serveJwks } from "./harness";

const database = openDatabase();
let doors: FourDoors;
const home = { homeCountry: "GB", baseCurrency: "GBP" };
beforeAll(async () => {
  doors = await openFourDoors(database);
});
afterAll(async () => {
  await doors.close();
  await database.$client.end();
});

const accountKinds = {
  transfer: ["checking", "checking"],
  cc_payment: ["checking", "credit_card"],
  balance_transfer: ["credit_card", "credit_card"],
  cash_advance: ["credit_card", "checking"],
  cash_withdrawal: ["checking", "cash"],
  loan_payment: ["checking", "loan"],
} as const satisfies Record<TransferKind, readonly [string, string]>;

async function createPair(
  spaceId: string,
  targetCurrency = "GBP",
  kind: TransferKind = "transfer",
) {
  return asService(database, "read write", async (db) => {
    const currency = "GBP";
    const source = crypto.randomUUID(),
      target = crypto.randomUUID();
    const [from, to] = accountKinds[kind];
    for (const [id, accountKind] of [
      [source, from],
      [target, to],
    ] as const)
      await db.insert(accounts).values({
        spaceId,
        id,
        kind: accountKind,
        classification:
          accountKind === "credit_card" || accountKind === "loan" ? "liability" : "asset",
        name: id === source ? "Current" : "Reserve",
        currency: id === source ? currency : targetCurrency,
        manual: true,
      });
    const row = { spaceId, currency, rawDescription: "Harbour reserve", manual: true };
    const outflowId = await insertRow(db, {
      ...row,
      accountId: source,
      amountMinor: -900,
      method: kind === "cash_withdrawal" ? "card_atm" : "transfer",
    });
    const inflowId = await insertRow(db, {
      ...row,
      accountId: target,
      currency: targetCurrency,
      amountMinor: 900,
    });
    const fee = await insertRow(db, {
      ...row,
      accountId: source,
      amountMinor: -30,
      manual: false,
      method: "fee",
      flowType: "fees_interest",
      providerTxnId: "synthetic-fee",
    });
    const [aId, bId] = orderedIds(outflowId, inflowId);
    const suggestionId = crypto.randomUUID();
    await db.insert(transferSuggestions).values({
      spaceId,
      id: suggestionId,
      aId,
      bId,
      kind,
      score: "0.8500",
      status: "open",
      evidence: { exact_amount: true },
    });
    return { outflowId, inflowId, target, fee, suggestionId };
  });
}

for (const door of DOORS)
  test(`[control:B14-PAIR] ${door} preserves selection, pair evidence and rejection memory`, async () => {
    const owner = await doors.mintPerson("pair-" + door, home);
    const other = await doors.mintPerson("other-" + door, home);
    const { spaceId } = owner;
    const scopes = [
      "transactions.read",
      "transactions.write",
      "transfers.write",
      "transfers.read",
      "rules.read",
    ];
    const bearer = await doors.mintKey(owner, scopes);
    const foreign = await doors.mintKey(other, scopes);
    const reader = await doors.mintKey(owner, ["transactions.read", "transfers.read"]);
    const { outflowId, inflowId, target, fee, suggestionId } = await createPair(spaceId);
    const call = async (procedure: string, input: Record<string, unknown> = {}) =>
      dataOf(await doors.call(door, { procedure, input, bearer }));
    const changes = () =>
      asService(database, "read only", async (db) =>
        (await db.select().from(activities).where(eq(activities.spaceId, spaceId))).map(
          (a) => a.type,
        ),
      );
    const before = await changes();
    for (const key of [foreign, reader]) {
      for (const [procedure, input] of [
        ["transactions.markTransfer", { id: outflowId, counterpartId: inflowId }],
        ["transfers.linkPair", { suggestionId }],
        ["transfers.reject", { suggestionId }],
        ["transfers.unlink", { id: suggestionId }],
      ] as const)
        expect((await doors.call(door, { procedure, input, bearer: key })).ok).toBe(false);
    }
    await database.transaction((tx) =>
      inRole(tx, { role: "authenticated", userId: ADMIN_ID, aal: "aal2" }, async (db) => {
        expect(await readSuggestions(db, spaceId)).toEqual({ items: [], unallocated: null });
        await expect(confirmPair(db, spaceId, { suggestionId })).rejects.toThrow(
          "Suggestion unavailable",
        );
      }),
    );
    expect(await changes()).toEqual(before);
    expect(await call("transfers.suggestions")).toMatchObject({
      items: [{ id: suggestionId, evidence: { exact_amount: true } }],
    });
    const summary = { total: 1, affectsFigures: 1, byKind: { transfer_pair: 1 } };
    expect(await call("duplicates.find")).toMatchObject({
      summary,
      items: [
        {
          kind: "transfer_pair",
          id: suggestionId,
          proposal: { outgoing: { id: outflowId }, incoming: { id: inflowId } },
        },
      ],
    });
    const limited = await doors.mintKey(owner, ["transactions.read"]);
    expect(
      dataOf(await doors.call(door, { procedure: "duplicates.find", input: {}, bearer: limited })),
    ).toMatchObject({ summary, items: [], complete: false, unallocated: null });
    const draft = {
      draftId: crypto.randomUUID(),
      priority: 0,
      effectiveFrom: "2026-10-01",
      name: "Reserve",
      conditions: { all: [{ field: "description", op: "prefix", value: "Harbour" }] },
      actions: { displayName: "Savings" },
    };
    expect(
      await call("rules.preview", {
        draft,
        similarToTransactionId: outflowId,
        transactionIds: [inflowId],
      }),
    ).toMatchObject({
      changes: [{ id: inflowId }],
      similarTransactions: [inflowId, fee].sort().map((id) => ({ id })),
    });
    const linked = LINKED.parse(
      await call("transfers.linkPair", { suggestionId, feeTxnIds: [fee] }),
    );
    expect(linked).toMatchObject({ outflowId, inflowId });
    const afterLink = await changes();
    const list = (key: string) =>
      doors.call(door, {
        procedure: "transfers.list",
        input: { id: linked.transferId },
        bearer: key,
      });
    expect(dataOf(await list(foreign))).toEqual({ items: [], nextAfterId: null });
    const outflow = { id: outflowId, amountMinor: -900 };
    const inflow = { id: inflowId, amountMinor: 900 };
    expect(dataOf(await list(reader))).toMatchObject({
      items: [
        {
          id: linked.transferId,
          kind: "transfer",
          status: "confirmed",
          score: "0.8500",
          outflow,
          inflow,
          fees: [{ id: fee, amountMinor: -30 }],
          evidence: { exact_amount: true },
          estimate: { state: "empty" },
        },
      ],
      nextAfterId: null,
    });
    expect(
      (
        await doors.call(door, {
          procedure: "transfers.unlink",
          input: { id: linked.transferId },
          bearer: foreign,
        })
      ).ok,
    ).toBe(false);
    expect(await changes()).toEqual(afterLink);
    for (const [id, peer] of [
      [outflowId, inflowId],
      [inflowId, outflowId],
    ] as const)
      expect(await call("transactions.get", { id })).toMatchObject({
        transfer: {
          id: linked.transferId,
          kind: "transfer",
          counterpart: { id: peer },
          fees: [{ id: fee, amountMinor: -30 }],
          estimate: { state: "empty" },
        },
      });
    for (const transfer of [true, false]) {
      for (const query of ["", "Harbour"]) {
        const read = TRANSACTIONS_READ.parse(
          await call(
            query ? "transactions.search" : "transactions.list",
            query ? { query, transfer } : { transfer },
          ),
        );
        expect(read.state === "empty" ? [] : read.data.items.map((row) => row.id).sort()).toEqual(
          transfer ? [outflowId, inflowId].sort() : [fee],
        );
      }
    }
    const { jobId } = z
      .object({ jobId: z.guid() })
      .parse(await call("export.transactions", { filter: { transfer: true, query: "Harbour" } }));
    const [selection] = await asService(database, "read only", (db) =>
      db.select().from(jobs).where(eq(jobs.id, jobId)),
    );
    expect(selection?.transactionIds?.sort()).toEqual([outflowId, inflowId].sort());
    const storage = z
      .object({ SUPABASE_URL: z.url(), SUPABASE_SECRET_KEY: z.string() })
      .parse(process.env);
    const response = await fetch(
      new URL(`/storage/v1/object/vault/${spaceId}/exports/${jobId}.zip`, storage.SUPABASE_URL),
      { method: "DELETE", headers: { apikey: storage.SUPABASE_SECRET_KEY } },
    );
    await response.body?.cancel();
    const [aId, bId] = orderedIds(outflowId, inflowId);
    expect(await call("transfers.unlink", { id: linked.transferId })).toEqual({ aId, bId });
    expect(dataOf(await list(reader))).toEqual({ items: [], nextAfterId: null });
    expect(await call("transactions.get", { id: inflowId })).toMatchObject({
      transfer: null,
      kind: "standard",
    });
    const marked = LINKED.parse(
      await call("transactions.markTransfer", { id: inflowId, counterpartId: outflowId }),
    );
    expect(await call("transfers.reject", { transferId: marked.transferId })).toEqual({ aId, bId });
    expect(await call("transfers.list")).toEqual({ items: [], nextAfterId: null });
    expect(await call("transfers.suggestions")).toMatchObject({ items: [] });
    expect(
      await asService(database, "read only", (db) =>
        db.select().from(rejectedTransfers).where(eq(rejectedTransfers.spaceId, spaceId)),
      ),
    ).toHaveLength(1);
    expect(await changes()).toEqual(
      expect.arrayContaining(["transfer_linked", "transfer_unlinked", "transfer_rejected"]),
    );
    const mirror = LINKED.parse(
      await call("transactions.markTransfer", {
        id: outflowId,
        accountId: target,
        amountMinor: 900,
      }),
    );
    expect(await call("transactions.get", { id: mirror.inflowId })).toMatchObject({
      synthetic: true,
      transferId: mirror.transferId,
    });
    await owner.user.drop();
    await other.user.drop();
  }, 30000);

test("MCP retries a truncated Transfer list without skipping pairs", async () => {
  const owner = await doors.mintPerson("transfer-pages", home);
  try {
    const { spaceId } = owner;
    const bearer = await doors.mintKey(owner, ["transfers.read"]);
    const expected: string[] = [];
    for (let i = 0; i < 52; i++) {
      const { suggestionId } = await createPair(spaceId);
      const event = await asService(database, "read write", (db) =>
        confirmPair(db, spaceId, { suggestionId }),
      );
      expected.push(LINKED.parse(event.payload).transferId);
    }
    expected.sort();
    const list = async (input: Record<string, unknown>) =>
      dataOf(await doors.call("mcp", { procedure: "transfers.list", bearer, input }));
    expect(await list({})).toMatchObject({
      nextAfterId: null,
      meta: { truncated: true, hint: expect.stringContaining("smaller limit") },
    });

    const limit = 20;
    const ids: string[] = [];
    let afterId: string | undefined;
    for (let offset = 0; offset < expected.length; offset += limit) {
      const page = TRANSFER_PAGE.parse(await list({ limit, afterId }));
      ids.push(...page.items.map(({ id }) => id));
      expect(page.nextAfterId).toBe(expected[offset + limit - 1] ?? null);
      afterId = page.nextAfterId ?? undefined;
    }
    expect(ids).toEqual(expected);
  } finally {
    await owner.user.drop();
  }
}, 30000);

test("[control:B14-REFUSE] reject a suggestion once and refuse stale acceptance on every Door", async () => {
  const owner = await doors.mintPerson("proposal", home);
  try {
    const { spaceId } = owner;
    const { suggestionId } = await createPair(spaceId);
    const bearer = await doors.mintKey(owner, ["transfers.read", "transfers.write"]);
    const input = { suggestionId };
    dataOf(await doors.call("rest", { procedure: "transfers.reject", bearer, input }));
    for (const door of DOORS) {
      expect(
        dataOf(await doors.call(door, { procedure: "transfers.suggestions", bearer, input: {} })),
      ).toMatchObject({ items: [] });
      for (const procedure of ["transfers.linkPair", "transfers.reject"])
        expect((await doors.call(door, { procedure, bearer, input })).ok).toBe(false);
    }
    await asService(database, "read only", async (db) => {
      expect(
        await db.select().from(rejectedTransfers).where(eq(rejectedTransfers.spaceId, spaceId)),
      ).toHaveLength(1);
      const audit = await db.select().from(activities).where(eq(activities.spaceId, spaceId));
      expect(audit.filter((a) => a.type.startsWith("transfer_")).map((a) => a.type)).toEqual([
        "transfer_rejected",
      ]);
    });
  } finally {
    await owner.user.drop();
  }
});

test("[control:B14-ESTIMATE] distinguish missing inputs, a real zero and an older currency", async () => {
  const owner = await doors.mintPerson("estimate", home);
  try {
    const { spaceId } = owner;
    const { outflowId, inflowId, fee } = await createPair(spaceId, "EUR");
    const bearer = await doors.mintKey(owner, [
      "transactions.read",
      "transfers.write",
      "transfers.read",
    ]);
    const pair = LINKED.parse(
      dataOf(
        await doors.call("trpc", {
          procedure: "transfers.linkPair",
          bearer,
          input: {
            outflowId: inflowId,
            inflowId: outflowId,
            suggestionId: undefined,
            feeTxnIds: [fee],
          },
        }),
      ),
    );
    const read = async () => {
      const detail = dataOf(
        await doors.call("trpc", {
          procedure: "transactions.get",
          bearer,
          input: { id: outflowId },
        }),
      );
      const { transfer } = z
        .object({
          transfer: z.object({
            fxSpreadMinor: z.int().nullable(),
            fxSpreadCurrency: z.string().nullable(),
            estimate: z.unknown(),
          }),
        })
        .parse(detail);
      for (const door of DOORS) {
        const page = dataOf(
          await doors.call(door, { procedure: "transfers.list", input: {}, bearer }),
        );
        expect(page).toMatchObject({
          items: [{ ...transfer, id: pair.transferId, fees: [{ id: fee, amountMinor: -30 }] }],
        });
      }
      return detail;
    };
    expect(await read()).toMatchObject({
      transfer: {
        fxSpreadMinor: null,
        fxSpreadCurrency: null,
        estimate: { state: "not_available", reason: "no_original_amount" },
      },
    });
    await asService(database, "read write", async (db) => {
      for (const [id, currency, amount] of [
        [outflowId, "GBP", -900],
        [inflowId, "EUR", 900],
      ] as const)
        await db
          .update(transactions)
          .set({ originalAmountMinor: amount, originalCurrency: currency })
          .where(eq(transactions.id, id));
      await db
        .update(transfers)
        .set({ fxSpreadMinor: 0, fxSpreadCurrency: "GBP" })
        .where(eq(transfers.id, pair.transferId));
    });
    expect(await read()).toMatchObject({
      transfer: {
        estimate: { state: "ready", data: { amount: { amountMinor: 0, currency: "GBP" } } },
      },
    });
    await asService(database, "read write", (db) =>
      db
        .update(transfers)
        .set({ fxSpreadCurrency: "EUR" })
        .where(eq(transfers.id, pair.transferId)),
    );
    expect(await read()).toMatchObject({
      transfer: {
        fxSpreadMinor: 0,
        fxSpreadCurrency: "EUR",
        estimate: { state: "not_available", reason: "missing_rate" },
      },
    });
  } finally {
    await owner.user.drop();
  }
});

for (const conflict of ["claimed fee", "leg as fee", "fee as leg", "fee as mirror source"] as const)
  test(`Transfer conflict: ${conflict} returns 409`, async () => {
    const owner = await doors.mintPerson("fee-conflict", home);
    try {
      const bearer = await doors.mintKey(owner, ["transfers.write", "transactions.write"]);
      const first = await createPair(owner.spaceId);
      const { outflowId, inflowId, fee, target } = await createPair(owner.spaceId);
      dataOf(
        await doors.call("rest", {
          procedure: "transfers.linkPair",
          bearer,
          input: { suggestionId: first.suggestionId, feeTxnIds: [first.fee] },
        }),
      );
      const input = {
        "claimed fee": { outflowId, inflowId, feeTxnIds: [first.fee] },
        "leg as fee": { outflowId: fee, inflowId, feeTxnIds: [fee] },
        "fee as leg": { outflowId: first.fee, inflowId },
        "fee as mirror source": { id: first.fee, accountId: target, amountMinor: 30 },
      }[conflict];
      const procedure = "id" in input ? "transactions.markTransfer" : "transfers.linkPair";
      expect(await doors.call("rest", { procedure, bearer, input })).toMatchObject({
        ok: false,
        status: 409,
        refusal: { code: "CONFLICT" },
      });
    } finally {
      await owner.user.drop();
    }
  });

test("Transfer conflict: fee updates allow only the current pair to keep its fee", async () => {
  const owner = await doors.mintPerson("fee-update", home);
  try {
    const { spaceId } = owner;
    const first = await createPair(spaceId);
    const second = await createPair(spaceId);
    const link = (suggestionId: string, fee: string) =>
      asService(database, "read write", async (db) => {
        const event = await confirmPair(db, spaceId, { suggestionId, feeTxnIds: [fee] });
        return LINKED.parse(event.payload).transferId;
      });
    const update = (id: string) =>
      asService(database, "read write", (db) => setTransferFees(db, spaceId, id, [first.fee]));
    await update(await link(first.suggestionId, first.fee));
    const other = await link(second.suggestionId, second.fee);
    await expect(update(other)).rejects.toMatchObject({ code: "CONFLICT" });
  } finally {
    await owner.user.drop();
  }
});

for (const [path, oneOf] of [
  [
    "/v1/transactions/{id}/mark-transfer",
    [
      {
        required: ["counterpartId"],
        not: { anyOf: [{ required: ["accountId"] }, { required: ["amountMinor"] }] },
      },
      {
        required: ["accountId", "amountMinor"],
        not: { anyOf: [{ required: ["counterpartId"] }, { required: ["feeTxnIds"] }] },
      },
    ],
  ],
  [
    "/v1/transfers/link-pair",
    [
      {
        required: ["suggestionId"],
        not: { anyOf: [{ required: ["outflowId"] }, { required: ["inflowId"] }] },
      },
      { required: ["outflowId", "inflowId"], not: { required: ["suggestionId"] } },
    ],
  ],
  ["/v1/transfers/reject", [{ required: ["transferId"] }, { required: ["suggestionId"] }]],
] as const) {
  test(`OpenAPI requires exactly one input mode for ${path}`, () => {
    expect(snapshotDocument().paths[path]?.post?.requestBody).toMatchObject({
      required: true,
      content: { "application/json": { schema: { oneOf } } },
    });
  });
}

for (const door of DOORS)
  test(`[control:S7-PAIRS] ${door} links all six Kinds and lists the same visible pairs on every Door`, async () => {
    const owner = await doors.mintPerson("owner", home);
    try {
      const { spaceId } = owner;
      const writer = await doors.mintKey(owner, ["transfers.write"]);
      const reader = await doors.mintKey(owner, ["transfers.read"]);
      const expected = [];
      for (const kind of TRANSFER_KINDS) {
        const { outflowId, inflowId, fee, target } = await createPair(spaceId, "GBP", kind);
        const input = { outflowId, inflowId, feeTxnIds: [fee] };
        expect(
          (await doors.call(door, { procedure: "transfers.linkPair", bearer: reader, input })).ok,
        ).toBe(false);
        const { transferId } = LINKED.parse(
          dataOf(
            await doors.call(door, { procedure: "transfers.linkPair", bearer: writer, input }),
          ),
        );
        const outflow = { id: outflowId, amountMinor: -900, currency: "GBP" };
        const inflow = { id: inflowId, accountId: target, amountMinor: 900, currency: "GBP" };
        expected.push({
          id: transferId,
          kind,
          status: "confirmed",
          score: "0.8500",
          evidence: { exact_amount: true },
          outflow,
          inflow,
          fees: [{ id: fee, amountMinor: -30, currency: "GBP" }],
          estimate: { state: "empty" },
        });
      }
      expected.sort((a, b) => a.id.localeCompare(b.id));
      const list = async (transport: typeof door, input: Record<string, unknown>) =>
        TRANSFER_PAGE.parse(
          dataOf(
            await doors.call(transport, { procedure: "transfers.list", input, bearer: reader }),
          ),
        );
      const page = await list(door, {});
      expect(page.items).toMatchObject(expected);
      expect(page.nextAfterId).toBeNull();
      const cli = await doors.cli(reader, ["transfers", "list", "--limit", "2", "--json"]);
      expect(cli.exitCode).toBe(0);
      expect(JSON.parse(cli.stdout)).toEqual(await list("rest", { limit: 2 }));
      const loan = page.items.find((row) => row.kind === "loan_payment");
      if (!loan) throw new Error("Missing loan payment");
      for (const transport of DOORS) {
        expect(await list(transport, { status: "confirmed" })).toEqual(page);
        const first = await list(transport, { limit: 2 });
        expect(first).toEqual({
          items: page.items.slice(0, 2),
          nextAfterId: page.items[1]?.id ?? null,
        });
        expect(await list(transport, { afterId: first.nextAfterId })).toEqual({
          items: page.items.slice(2),
          nextAfterId: null,
        });
        for (const accountId of [loan.outflow.accountId, loan.inflow.accountId]) {
          expect(
            await list(transport, {
              accountId,
              kind: "loan_payment",
              status: "confirmed",
              limit: 1,
            }),
          ).toEqual({ items: [loan], nextAfterId: null });
        }
        expect(await list(transport, { status: "auto" })).toEqual({ items: [], nextAfterId: null });
      }
      const audit = await asService(database, "read only", (db) =>
        db.select().from(activities).where(eq(activities.spaceId, spaceId)),
      );
      const linked = audit.filter((a) => a.type === "transfer_linked");
      expect(linked).toHaveLength(expected.length);
      for (const pair of expected)
        expect(linked).toContainEqual(
          expect.objectContaining({
            door,
            actorKind: "agent",
            payload: expect.objectContaining({
              transferId: pair.id,
              kind: pair.kind,
              outflowId: pair.outflow.id,
              inflowId: pair.inflow.id,
              status: pair.status,
            }),
          }),
        );
      await database.transaction(async (tx) => {
        for (const userId of [ADMIN_ID, OTHER_ID])
          await inRole(tx, { role: "authenticated", userId, aal: "aal2" }, async (db) => {
            expect(await listTransfers(db, spaceId, { id: loan.id })).toEqual({
              items: [],
              nextAfterId: null,
            });
          });
      });
      if (door === "rest") {
        for (const limit of ["1.1", "0x2", "201", "0"])
          expect(
            await doors.call("rest", {
              procedure: "transfers.list",
              bearer: reader,
              input: { limit },
            }),
          ).toMatchObject({ ok: false, status: 400 });
        await expect(
          database.transaction(async (tx) => {
            await inRole(tx, { role: "sumdoor_service" }, async (db) => {
              await db
                .update(transactions)
                .set({ removedAt: "2026-10-31T00:00:00Z" })
                .where(eq(transactions.id, loan.inflow.id));
              expect(await listTransfers(db, spaceId, { id: loan.id })).toEqual({
                items: [],
                nextAfterId: null,
              });
            });
            throw new Error("Rollback hidden leg");
          }),
        ).rejects.toThrow("Rollback hidden leg");
      }
    } finally {
      await owner.user.drop();
    }
  }, 30000);

test("refused reads and writes leave the owner's legs, links, refusals and Rules unchanged", async () => {
  const owner = await doors.mintPerson("review-owner", home);
  const other = await doors.mintPerson("review-other", home);
  const jwks = await serveJwks();
  const admin = await openFourDoors(database, undefined, {}, jwks.supabaseUrl);
  try {
    const { spaceId } = owner;
    const first = await createPair(spaceId);
    const second = await createPair(spaceId);
    const pending = await createPair(spaceId);
    const allowed = (procedure: string, input: Record<string, unknown>) =>
      doors.call("trpc", { bearer: owner.jwt, procedure, input }).then(dataOf);
    const { transferId } = LINKED.parse(
      await allowed("transfers.linkPair", { suggestionId: first.suggestionId }),
    );
    await allowed("transfers.reject", { suggestionId: second.suggestionId });
    const rule = RULE.parse(
      await allowed("rules.create", {
        name: "Reserve",
        priority: 0,
        effectiveFrom: "2026-10-01",
        conditions: { all: [{ field: "description", op: "prefix", value: "Harbour" }] },
        actions: { displayName: "Savings" },
      }),
    );
    const ruleId = rule.id;
    const { previewRevision } = RULE_PREVIEW_RESULT.parse(
      await allowed("rules.preview", { ruleId }),
    );
    const snapshot = () =>
      asService(database, "read only", async (db) => ({
        rows: await db
          .select()
          .from(transactions)
          .where(eq(transactions.spaceId, spaceId))
          .orderBy(transactions.id),
        links: await db.select().from(transfers).where(eq(transfers.spaceId, spaceId)),
        refusals: await db
          .select()
          .from(rejectedTransfers)
          .where(eq(rejectedTransfers.spaceId, spaceId)),
        suggestions: await db
          .select()
          .from(transferSuggestions)
          .where(eq(transferSuggestions.spaceId, spaceId))
          .orderBy(transferSuggestions.id),
        rules: await db.select().from(rules).where(eq(rules.spaceId, spaceId)),
        runs: await db.select().from(ruleRuns).where(eq(ruleRuns.spaceId, spaceId)),
      }));
    const before = await snapshot();
    expect(before.links).toMatchObject([{ id: transferId }]);
    expect(before.refusals).toHaveLength(1);
    expect(before.rules).toMatchObject([{ id: ruleId }]);
    const reader = await doors.mintKey(owner, ["transactions.read"]);
    const foreign = await doors.mintKey(other, [
      "transactions.read",
      "transactions.write",
      "transfers.read",
      "transfers.write",
      "rules.read",
      "rules.write",
    ]);
    const read = dashboardReads(doors, reader);
    const original = await read("transactions.get", { id: first.outflowId });
    expect(original).toMatchObject({ id: first.outflowId, transferId });
    const platform = await jwks.sign(ADMIN_ID, "aal2");
    const scopeRequired = (requiredScope: string) => ({ code: "SCOPE_REQUIRED", requiredScope });
    for (const door of DOORS) {
      for (const bearer of [foreign, reader, ...(door === "trpc" ? [platform] : [])]) {
        const call = (procedure: string, input: Record<string, unknown>) =>
          (bearer === platform ? admin : doors).call(door, { bearer, procedure, input });
        const pairs = await call("transfers.list", { id: transferId });
        const suggestions = await call("transfers.suggestions", {});
        const definitions = await call("rules.list", {});
        const detail = await call("transactions.get", { id: first.outflowId });
        if (bearer === reader) {
          expect(dataOf(detail)).toEqual(original);
          expect(refusalOf(pairs)).toEqual(scopeRequired("transfers.read"));
          expect(refusalOf(suggestions)).toEqual(scopeRequired("transfers.read"));
          expect(refusalOf(definitions)).toEqual(scopeRequired("rules.read"));
        } else {
          expect(refusalOf(detail)).toEqual({ code: "FORBIDDEN" });
          expect(dataOf(pairs)).toMatchObject({ items: [] });
          expect(dataOf(suggestions)).toEqual({ items: [], unallocated: null });
          expect(dataOf(definitions)).toMatchObject({ rules: [] });
        }
        for (const [procedure, input, scope] of [
          ["transfers.linkPair", { suggestionId: pending.suggestionId }, "transfers.write"],
          ["transfers.reject", { suggestionId: pending.suggestionId }, "transfers.write"],
          ["transfers.unlink", { id: transferId }, "transfers.write"],
          ["transfers.reject", { transferId }, "transfers.write"],
          [
            "transactions.markTransfer",
            { id: second.outflowId, counterpartId: second.inflowId },
            "transactions.write",
          ],
          ["rules.preview", { ruleId }, "rules.read"],
          [
            "rules.applyRule",
            { ruleId, previewRevision, mutationId: crypto.randomUUID() },
            "rules.write",
          ],
        ] as const)
          expect(refusalOf(await call(procedure, input))).toEqual(
            bearer === reader ? scopeRequired(scope) : { code: "FORBIDDEN" },
          );
        expect(await snapshot()).toEqual(before);
      }
    }
  } finally {
    await admin.close();
    await jwks.stop();
    await other.user.drop();
    await owner.user.drop();
  }
}, 30000);
