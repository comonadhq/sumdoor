import { afterAll, expect, test } from "bun:test";

import { createAttachment } from "@sumdoor/db/queries/attachments";
import { transactions } from "@sumdoor/db/schema";

import { inboxMatchCandidates } from "../read-contracts";
import { openRecomputeStores } from "./recompute-commits";
import { insertRow, mintAccount } from "./snapshot-fixture";

const stores = openRecomputeStores(1);
const db = stores.owner;
afterAll(() => stores.close());
const query = {
  type: "receipt",
  name: "Copper Mill",
  date: "2026-06-01",
  amountMinor: 10000,
  currency: "EUR",
  excludeTransactionIds: [],
} as const;

test("[control:MATCH-WINDOW] Ledger applies inclusive dates and each money or name alternative", async () => {
  await stores.withCommittedSpace("EUR", "EUR", async (space) => {
    const { spaceId, currency, accountId } = space;
    const insert = (bookedDate: string, amountMinor: number, rawDescription = "Different") =>
      insertRow(db, { spaceId, currency, accountId, bookedDate, amountMinor, rawDescription });
    const first = await insert("2026-03-03", -12500);
    await insert("2026-03-02", -10000);
    const last = await insert("2026-07-01", -7500);
    const extra = await insert("2026-07-02", -10000);
    const invoice = await insert("2026-10-02", -10000);
    await insert("2026-10-03", -10000);
    await insert(query.date, -12501);
    const name = await insert(query.date, -99999, "Copper Mill");
    const foreign = await mintAccount(db, spaceId, "USD");
    const fx = (baseAmountMinor: number) =>
      insertRow(db, {
        spaceId,
        accountId: foreign,
        currency: "USD",
        bookedDate: query.date,
        amountMinor: -98765,
        baseAmountMinor,
        baseCurrency: "EUR",
        fxRate: "1.0000000000",
        fxRateDate: query.date,
      });
    const converted = await fx(-15000);
    await fx(-15001);
    const read = async (type: "receipt" | "invoice") =>
      (await inboxMatchCandidates(stores.jobs, spaceId, { ...query, type })).candidates.map(
        (row) => row.id,
      );
    expect((await read("receipt")).sort()).toEqual([first, last, name, converted].sort());
    expect((await read("invoice")).sort()).toEqual(
      [first, last, extra, invoice, name, converted].sort(),
    );
    const small = await insert(query.date, -200);
    await insert(query.date, -201);
    const minor = await inboxMatchCandidates(db, spaceId, {
      ...query,
      name: null,
      amountMinor: 100,
    });
    expect(minor.candidates.map((row) => row.id)).toEqual([small]);
    expect(
      await inboxMatchCandidates(db, spaceId, { ...query, currency: "USD", date: "1900-01-01" }),
    ).toMatchObject({ reason: "missing_rate", base: { amountMinor: null } });
  });
});

test("[control:MATCH-CAP] filter before the cap and break equal name scores by ID", async () => {
  await stores.withCommittedSpace("EUR", "EUR", async ({ spaceId, accountId, currency }) => {
    const row = {
      spaceId,
      accountId,
      currency,
      bookedDate: query.date,
      amountMinor: -10000,
      status: "posted",
      rawDescription: query.name,
    } as const;
    const inserted = await db
      .insert(transactions)
      .values(Array.from({ length: 34 }, () => row))
      .returning({ id: transactions.id });
    const [attached, proposed, ...others] = inserted.map((r) => r.id).sort();
    if (!attached || !proposed) throw new Error("Missing rows");
    await createAttachment(db, spaceId, {
      transactionId: attached,
      path: spaceId + "/attachments/test.pdf",
      kind: "receipt",
    });
    await db.insert(transactions).values([
      { ...row, status: "pending" },
      { ...row, mergedIntoId: attached },
      { ...row, supersededById: attached },
      { ...row, removedAt: "2026-06-01T00:00:00Z" },
    ]);
    const read = await inboxMatchCandidates(db, spaceId, {
      ...query,
      excludeTransactionIds: [proposed],
    });
    expect(read.candidates.map((r) => r.id)).toEqual(others.slice(0, 30));
    expect((await inboxMatchCandidates(db, crypto.randomUUID(), query)).candidates).toEqual([]);
    expect(
      (await inboxMatchCandidates(db, spaceId, { ...query, source: { transactionId: attached } }))
        .candidates,
    ).toEqual([]);
  });
});

test("[control:MATCH-TRIGRAM] the shorter Transaction name alone admits and ranks a candidate", async () => {
  await stores.withCommittedSpace("EUR", "EUR", async ({ spaceId, accountId, currency }) => {
    const id = await insertRow(db, {
      spaceId,
      accountId,
      currency,
      bookedDate: query.date,
      amountMinor: -99999,
      baseAmountMinor: -99999,
      baseCurrency: currency,
      fxRate: "1.0000000000",
      fxRateDate: query.date,
      displayName: "Amazon",
    });
    const { candidates } = await inboxMatchCandidates(db, spaceId, {
      ...query,
      name: "Amazon UK Services Marketplace Ltd",
    });
    expect(candidates).toHaveLength(1);
    expect(candidates[0]).toMatchObject({ id, similarity: 1 });
  });
});
