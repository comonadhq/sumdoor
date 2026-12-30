import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { type SQL, sql } from "drizzle-orm";

import { accounts, importBatches, tags, wallets } from "../schema";
import { openOwnerTestDb, type OwnerTestDb } from "../test/owner";
import { inRole, type SeededPersonas, type TestRole } from "../test/roles";
import type { Db } from "./db";
import {
  buildListTransactionsQuery,
  listTransactions,
  type ListTransactionsOptions,
  type SearchMatchMode,
  searchTransactions,
  TRANSACTIONS_LIST_MAX_LIMIT,
} from "./transactions";

type PlanNode = {
  readonly "Node Type": string;
  readonly "Relation Name"?: string;
  readonly "Index Name"?: string;
  readonly Plans?: readonly PlanNode[];
};

type PagePosition = "first" | "middle" | "last";

type TimingStats = {
  readonly shape: string;
  readonly medianMs: number;
  readonly maxMs: number;
  readonly items: number;
  readonly nextCursorPresent: boolean;
  readonly indexes: readonly string[];
};

const OWNER_TOTAL_ROWS = 50_000;
const ACCOUNT_A_ROWS = 25_000;
const ACCOUNT_B_ROWS = 25_000;
const OTHER_SPACE_ROWS = 500;
const WARMUP_CALLS = 3;
const MEASURED_CALLS = 20;
const EXTRA_FILTER_CALLS = 5;
const EXTRA_SEARCH_CALLS = 3;
const MAX_MEDIAN_MS = 50;
const MAX_EVERY_ROW_SEARCH_MS = 500;
const NON_NEGATIVE_INT_PATTERN = /^\d+$/;

let helper: OwnerTestDb;
let personas: SeededPersonas;

beforeAll(async () => {
  helper = await openOwnerTestDb();
  personas = await helper.seededPersonas();
});

afterAll(async () => {
  await helper?.close();
});

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parsePlanNode(value: unknown): PlanNode {
  if (!isRecord(value)) {
    throw new Error("EXPLAIN plan node must be an object");
  }
  const nodeType = value["Node Type"];
  if (typeof nodeType !== "string" || nodeType.length === 0) {
    throw new Error("EXPLAIN plan node is missing Node Type");
  }
  const relationName = value["Relation Name"];
  if (relationName !== undefined && typeof relationName !== "string") {
    throw new Error("EXPLAIN plan node has non-string Relation Name");
  }
  const indexName = value["Index Name"];
  if (indexName !== undefined && typeof indexName !== "string") {
    throw new Error("EXPLAIN plan node has non-string Index Name");
  }
  const rawPlans = value.Plans;
  let plans: PlanNode[] | undefined;
  if (rawPlans !== undefined) {
    if (!Array.isArray(rawPlans)) {
      throw new Error("EXPLAIN plan node has non-array Plans");
    }
    plans = rawPlans.map(parsePlanNode);
  }
  return {
    "Node Type": nodeType,
    "Relation Name": relationName,
    "Index Name": indexName,
    Plans: plans,
  };
}

function parsePlanRoot(rows: ReadonlyArray<Record<string, unknown>>): PlanNode {
  const first = rows[0];
  if (first === undefined) {
    throw new Error("EXPLAIN returned no rows");
  }
  const raw = first["QUERY PLAN"];
  const list: unknown = typeof raw === "string" ? JSON.parse(raw) : raw;
  if (!Array.isArray(list) || list.length === 0 || !isRecord(list[0]) || !isRecord(list[0].Plan)) {
    throw new Error("EXPLAIN returned unexpected JSON structure");
  }
  return parsePlanNode(list[0].Plan);
}

function parseCapturedPlan(plan: string): PlanNode {
  const parsed: unknown = JSON.parse(plan);
  if (!isRecord(parsed)) {
    throw new Error("captured plan must be an object");
  }
  return parsePlanNode(parsed.Plan);
}

function collectNodes(root: PlanNode): PlanNode[] {
  const nodes: PlanNode[] = [root];
  if (root.Plans !== undefined) {
    for (const child of root.Plans) {
      nodes.push(...collectNodes(child));
    }
  }
  return nodes;
}

function medianOf(values: readonly number[]): number {
  if (values.length === 0) {
    throw new Error("medianOf requires at least one sample");
  }
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const upper = sorted[mid];
  if (upper === undefined) {
    throw new Error("medianOf failed to read midpoint");
  }
  if (sorted.length % 2 === 1) {
    return upper;
  }
  const lower = sorted[mid - 1];
  if (lower === undefined) {
    throw new Error("medianOf failed to read lower midpoint");
  }
  return (lower + upper) / 2;
}

async function countTableRows(tx: Db, query: SQL): Promise<number> {
  const rows = await tx.execute(query);
  const first = rows[0];
  if (first === undefined) {
    throw new Error("expected count query to return a row");
  }
  const value = first.cnt;
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value) || value < 0) {
      throw new Error(`expected non-negative safe integer count, got ${String(value)}`);
    }
    return value;
  }
  if (typeof value === "string" && NON_NEGATIVE_INT_PATTERN.test(value)) {
    const parsed = Number(value);
    if (!Number.isSafeInteger(parsed)) {
      throw new Error(`expected safe integer count, got ${value}`);
    }
    return parsed;
  }
  throw new Error(`expected integer row count, got ${String(value)}`);
}

type FixtureBroadcastIds = {
  readonly ownerTopic: string;
  readonly otherTopic: string;
  readonly walletA: string;
  readonly walletB: string;
  readonly walletOther: string;
  readonly accountA: string;
  readonly accountB: string;
  readonly otherAccount: string;
  readonly batchId: string;
  readonly tagId: string;
  readonly sampleTxnA: string;
  readonly sampleTxnB: string;
  readonly sampleTxnOther: string;
};

async function seedAccount(
  tx: Db,
  spaceId: string,
  name: string,
  currency: string,
): Promise<{ readonly walletId: string; readonly accountId: string }> {
  const [wallet] = await tx
    .insert(wallets)
    .values({ spaceId, name: `${name} Wallet` })
    .returning({ id: wallets.id });
  if (wallet === undefined) throw new Error("expected wallet");

  const [account] = await tx
    .insert(accounts)
    .values({
      spaceId,
      walletId: wallet.id,
      name,
      kind: "checking",
      classification: "asset",
      currency,
      manual: true,
    })
    .returning({ id: accounts.id });
  if (account === undefined) throw new Error("expected account");
  return { walletId: wallet.id, accountId: account.id };
}

async function readSampleTransactionId(tx: Db, accountId: string): Promise<string> {
  const rows = await tx.execute(
    sql`select id::text as id from public.transactions where account_id = ${accountId}::uuid order by id asc limit 1`,
  );
  const id = rows[0]?.id;
  if (typeof id !== "string" || id.length === 0) {
    throw new Error("expected sample transaction id");
  }
  return id;
}

async function countFixtureBroadcasts(tx: Db, ids: FixtureBroadcastIds): Promise<number> {
  return countTableRows(
    tx,
    sql`
      select count(*)::int as cnt
      from realtime.messages m
      where m.topic in (${ids.ownerTopic}, ${ids.otherTopic})
        and (
          (m.payload ->> 'table' = 'wallets' and m.payload -> 'record' ->> 'id' in (${ids.walletA}, ${ids.walletB}, ${ids.walletOther}))
          or (m.payload ->> 'table' = 'accounts' and m.payload -> 'record' ->> 'id' in (${ids.accountA}, ${ids.accountB}, ${ids.otherAccount}))
          or (m.payload ->> 'table' = 'import_batches' and m.payload -> 'record' ->> 'id' = ${ids.batchId})
          or (m.payload ->> 'table' = 'tags' and m.payload -> 'record' ->> 'id' = ${ids.tagId})
          or (m.payload ->> 'table' = 'transaction_tags' and m.payload -> 'record' ->> 'tag_id' = ${ids.tagId})
          or (m.payload ->> 'table' = 'transactions' and m.payload -> 'record' ->> 'id' in (${ids.sampleTxnA}, ${ids.sampleTxnB}, ${ids.sampleTxnOther}))
        )
    `,
  );
}

async function findCursorsByWalking(
  tx: Db,
  spaceId: string,
  filters: ListTransactionsOptions["filters"],
): Promise<{
  readonly middleCursor: string;
  readonly lastPageCursor: string;
  readonly totalRows: number;
}> {
  const cursors: string[] = [];
  let cursor: string | undefined;
  let totalRows = 0;

  while (true) {
    const page = await listTransactions(tx, spaceId, {
      filters,
      cursor,
      limit: TRANSACTIONS_LIST_MAX_LIMIT,
    });
    totalRows += page.items.length;
    if (page.nextCursor === null) {
      break;
    }
    cursors.push(page.nextCursor);
    cursor = page.nextCursor;
  }

  if (cursors.length < 2) {
    throw new Error(`expected at least 3 pages for timing fixture, got ${cursors.length + 1}`);
  }
  const middleCursor = cursors[Math.floor(cursors.length / 2)];
  const lastPageCursor = cursors[cursors.length - 1];
  if (middleCursor === undefined || lastPageCursor === undefined) {
    throw new Error("expected middle and last page cursors");
  }
  return { middleCursor, lastPageCursor, totalRows };
}

async function measureListShape(
  tx: Db,
  spaceId: string,
  shape: string,
  position: PagePosition,
  options: ListTransactionsOptions,
): Promise<TimingStats> {
  const explainRows = await tx.execute(
    sql`explain (format json) ${buildListTransactionsQuery(tx, spaceId, options)}`,
  );
  const root = parsePlanRoot(explainRows);
  const nodes = collectNodes(root);

  const sortNodes = nodes.filter(
    (node) => node["Node Type"] === "Sort" || node["Node Type"] === "Incremental Sort",
  );
  const seqScanTxns = nodes.filter(
    (node) => node["Node Type"] === "Seq Scan" && node["Relation Name"] === "transactions",
  );
  const indexScansOnTxns = nodes.filter(
    (node) =>
      (node["Node Type"] === "Index Scan" || node["Node Type"] === "Index Only Scan") &&
      node["Relation Name"] === "transactions" &&
      typeof node["Index Name"] === "string" &&
      node["Index Name"].length > 0,
  );
  expect(sortNodes).toEqual([]);
  expect(seqScanTxns).toEqual([]);
  expect(indexScansOnTxns.length).toBeGreaterThan(0);

  for (let i = 0; i < WARMUP_CALLS; i += 1) {
    await listTransactions(tx, spaceId, options);
  }

  const samples: number[] = [];
  let lastItems = 0;
  let lastNextCursorPresent = false;
  for (let i = 0; i < MEASURED_CALLS; i += 1) {
    const start = performance.now();
    const page = await listTransactions(tx, spaceId, options);
    samples.push(performance.now() - start);
    lastItems = page.items.length;
    lastNextCursorPresent = page.nextCursor !== null;
  }

  if (position === "last") {
    expect(lastItems).toBeGreaterThan(0);
    expect(lastItems).toBeLessThanOrEqual(200);
    expect(lastNextCursorPresent).toBe(false);
  } else {
    expect(lastItems).toBe(200);
    expect(lastNextCursorPresent).toBe(true);
  }

  const medianMs = medianOf(samples);
  const maxMs = Math.max(...samples);
  expect(medianMs).toBeLessThan(MAX_MEDIAN_MS);

  const indexes = indexScansOnTxns
    .map((node) => node["Index Name"])
    .filter((name): name is string => typeof name === "string");

  return {
    shape,
    medianMs,
    maxMs,
    items: lastItems,
    nextCursorPresent: lastNextCursorPresent,
    indexes,
  };
}

type SearchCase = {
  readonly query: string;
  readonly matchMode: SearchMatchMode;
  readonly index: string;
  readonly statements: number;
};

type SearchPlanStats = {
  readonly role: TestRole["role"];
  readonly query: string;
  readonly indexes: readonly string[];
};

const SEARCH_CASES: readonly SearchCase[] = [
  { query: "waitrose", matchMode: "fts", index: "transactions_fts_idx", statements: 1 },
  { query: "tesco", matchMode: "fts", index: "transactions_fts_idx", statements: 1 },
  { query: "card", matchMode: "fts", index: "transactions_fts_idx", statements: 1 },
  {
    query: "supermrket",
    matchMode: "trgm",
    index: "transactions_raw_description_trgm_idx",
    statements: 2,
  },
];

function scansOfTransactions(plans: readonly string[]): {
  readonly relationNodes: readonly string[];
  readonly indexes: readonly string[];
} {
  const nodes = plans.flatMap((plan) => collectNodes(parseCapturedPlan(plan)));
  return {
    relationNodes: nodes
      .filter((node) => node["Relation Name"] === "transactions")
      .map((node) => node["Node Type"]),
    indexes: [
      ...new Set(
        nodes
          .map((node) => node["Index Name"])
          .filter((name): name is string => name?.startsWith("transactions_") === true),
      ),
    ],
  };
}

async function checkSearchPlans(
  tx: Db,
  spaceId: string,
  role: TestRole,
): Promise<SearchPlanStats[]> {
  const stats: SearchPlanStats[] = [];
  for (const entry of SEARCH_CASES) {
    const search = (roleTx: Db) =>
      searchTransactions(roleTx, spaceId, { query: entry.query, limit: 200 });
    const captured = await helper.capturePlans(tx, () => inRole(tx, role, search));
    expect(captured.result.matchMode).toBe(entry.matchMode);
    expect(captured.result.items.length).toBeGreaterThan(0);
    const scans = scansOfTransactions(captured.plans);
    expect(scans.relationNodes.length).toBeGreaterThan(0);
    expect(scans.relationNodes).not.toContain("Seq Scan");
    expect(scans.indexes).toContain(entry.index);

    const counted = await inRole(tx, role, (roleTx) =>
      helper.countStatements(() => search(roleTx)),
    );
    expect(counted.statements).toBe(entry.statements);
    stats.push({ role: role.role, query: entry.query, indexes: scans.indexes });
  }
  return stats;
}

async function measureSampled(
  warmups: number,
  calls: number,
  work: () => Promise<number>,
): Promise<{ readonly medianMs: number; readonly maxMs: number; readonly items: number }> {
  for (let i = 0; i < warmups; i += 1) {
    await work();
  }
  const samples: number[] = [];
  let items = 0;
  for (let i = 0; i < calls; i += 1) {
    const start = performance.now();
    items = await work();
    samples.push(performance.now() - start);
  }
  expect(items).toBeGreaterThan(0);
  return { medianMs: medianOf(samples), maxMs: Math.max(...samples), items };
}

test("a row lock in an unseen Space uses the Transaction id after ANALYZE on 22 Spaces", async () => {
  await helper.withRolledBackTransaction(async (tx) => {
    // Start with fresh index pages even after the 50k fixture. Rollback restores the seed and its indexes.
    await tx.execute(
      sql`truncate public.transactions, public.transaction_tags, public.transaction_splits, public.attachments,
        public.match_suggestions, public.transfers, public.transfer_suggestions, public.rejected_transfers,
        public.duplicate_candidates, public.bill_occurrences`,
    );
    const prefix = crypto.randomUUID();
    await tx.execute(sql`
      insert into auth.users (id, email)
      select gen_random_uuid(), ${prefix} || n || '@example.test' from generate_series(1, 22) n
    `);
    // Interleave Spaces with one Transaction per Account so only the nullable keys have many repeats.
    await tx.execute(sql`
      with seeded as (
        insert into public.accounts (space_id, name, kind, classification, currency)
        select s.id, n::text, 'checking', 'asset', 'GBP'
        from public.spaces s join public.users u on u.id = s.owner_id
        cross join generate_series(1, 10) n
        where u.email like ${prefix + "%"}
        returning space_id, id, name
      )
      insert into public.transactions (space_id, account_id, booked_date, currency, amount_minor, status)
      select space_id, id, current_date, 'GBP', 1, 'posted' from seeded order by name, space_id
    `);
    expect(
      await countTableRows(
        tx,
        sql`select count(distinct space_id)::int as cnt from public.transactions`,
      ),
    ).toBe(22);
    await tx.execute(sql`analyze public.transactions`);

    const { spaceId } = personas.owner;
    const { accountId } = await seedAccount(tx, spaceId, "Unseen", "GBP");
    await tx.execute(sql`
      insert into public.transactions (space_id, account_id, booked_date, currency, amount_minor, status)
      select ${spaceId}, ${accountId}, current_date, 'GBP', n, 'posted' from generate_series(1, 32) n
    `);
    const id = await readSampleTransactionId(tx, accountId);
    async function scanIndex(condition: SQL) {
      const rows = await tx.execute(sql`
        explain (format json) select id from public.transactions
        where space_id = ${spaceId} and ${condition}
      `);
      return collectNodes(parsePlanRoot(rows)).find((node) => node["Index Name"])?.["Index Name"];
    }

    expect(await scanIndex(sql`id = ${id} for update`)).toMatch(
      /^transactions_(space_id_id_key|pkey)$/,
    );
    expect(await scanIndex(sql`import_batch_id = ${id}`)).toBe(
      "transactions_space_import_batch_idx",
    );
    expect(await scanIndex(sql`merged_into_id = ${id}`)).toBe(
      "transactions_space_id_merged_into_id_idx",
    );
    expect(await scanIndex(sql`superseded_by_id = ${id}`)).toBe(
      "transactions_space_id_superseded_by_id_idx",
    );
  });
});

describe("packages/db/src/queries/transactions.ts 50k-row timing and plan fixture", () => {
  test("[control:B07-S5-TIMING-50K] meets plan, statement-count, and <50ms median clauses across 9 pinned shapes and rolls back with zero residue", async () => {
    const fixtureIds = await helper.withRolledBackTransaction(async (tx) => {
      const triggerRows = await tx.execute(sql`
          select tgenabled
          from pg_catalog.pg_trigger
          where tgrelid = 'public.transactions'::regclass
            and tgname = 'transactions_broadcast'
            and not tgisinternal
        `);
      expect(triggerRows[0]?.tgenabled).toBe("O");

      const seededA = await seedAccount(tx, personas.owner.spaceId, "Timing GBP", "GBP");
      const seededB = await seedAccount(tx, personas.owner.spaceId, "Timing EUR", "EUR");
      const seededOther = await seedAccount(tx, personas.other.spaceId, "Other GBP", "GBP");
      const accountA = seededA.accountId;
      const accountB = seededB.accountId;
      const otherAccount = seededOther.accountId;

      const [batch] = await tx
        .insert(importBatches)
        .values({
          spaceId: personas.owner.spaceId,
          accountId: accountA,
          source: "csv",
          fileSha256: "b".repeat(64),
          mapping: {},
          signage: "outflow_negative",
          rowCount: 500,
          status: "completed",
        })
        .returning({ id: importBatches.id });
      if (batch === undefined) throw new Error("expected import batch");

      const dateRange = { dateFrom: "2025-06-01", dateTo: "2025-12-31" };
      const beforeOwnerVisible = await countTableRows(
        tx,
        sql`select count(*)::int as cnt from public.transactions where space_id = ${personas.owner.spaceId}::uuid and merged_into_id is null and superseded_by_id is null and removed_at is null`,
      );
      const beforeOwnerDateRange = await countTableRows(
        tx,
        sql`select count(*)::int as cnt from public.transactions where space_id = ${personas.owner.spaceId}::uuid and merged_into_id is null and superseded_by_id is null and removed_at is null and effective_date >= ${dateRange.dateFrom}::date and effective_date <= ${dateRange.dateTo}::date`,
      );

      const [tag] = await tx
        .insert(tags)
        .values({
          spaceId: personas.owner.spaceId,
          name: `TimingTag-${crypto.randomUUID().slice(0, 8)}`,
        })
        .returning({ id: tags.id });
      if (tag === undefined) throw new Error("expected tag");

      const loadStart = performance.now();
      await tx.execute(sql`
          insert into public.transactions (
            space_id,
            account_id,
            booked_date,
            amount_minor,
            currency,
            status,
            kind,
            flow_type,
            raw_description,
            manual,
            import_batch_id
          )
          select
            ${personas.owner.spaceId}::uuid,
            case when g <= ${ACCOUNT_A_ROWS} then ${accountA}::uuid else ${accountB}::uuid end,
            date '2025-01-01' + ((g - 1) % 500),
            (((g % 200) - 100) * 100)::bigint,
            case when g <= ${ACCOUNT_A_ROWS} then 'GBP' else 'EUR' end,
            case
              when g % 25 = 0 then 'pending'
              when g % 50 = 1 then 'excluded'
              else 'posted'
            end,
            case
              when g % 40 = 0 then 'transfer'
              when g % 40 = 1 then 'refund'
              else 'standard'
            end,
            case
              when g % 40 = 0 then 'transfer'
              when g % 40 = 1 then 'refund'
              when ((g % 200) - 100) > 0 then 'income'
              when g % 3 = 0 then 'essential_regular'
              else 'discretionary_irregular'
            end,
            case
              when g = 1 then 'WAITROSE SUPERMARKET LONDON CENTRAL'
              when g = 2 then 'MONTHLY SUBSCRIPTION PLAN BRISTOL'
              when g % 4 = 0 then 'TESCO EXPRESS MANCHESTER NORTH'
              when g % 4 = 1 then 'SAINSBURYS LOCAL EDINBURGH SOUTH'
              when g % 4 = 2 then 'COOP FOOD OXFORD STREET'
              else 'PRET A MANGER CANARY WHARF'
            end || ' CARD',
            true,
            case when g <= 500 then ${batch.id}::uuid else null end
          from generate_series(1, ${OWNER_TOTAL_ROWS}) as g
        `);
      const loadMs = performance.now() - loadStart;
      await tx.execute(sql`analyze public.transactions`);

      const ownerTopic = `space:${personas.owner.spaceId}`;
      const otherTopic = `space:${personas.other.spaceId}`;
      const broadcastMessages = await countTableRows(
        tx,
        sql`
          select count(*)::int as cnt
          from realtime.messages m
          join public.transactions t
            on t.id = (m.payload -> 'record' ->> 'id')::uuid
           and t.account_id in (${accountA}::uuid, ${accountB}::uuid)
          where m.topic = ${ownerTopic}
            and m.payload ->> 'table' = 'transactions'
            and m.payload -> 'record' ? 'id'
        `,
      );
      expect(broadcastMessages).toBe(OWNER_TOTAL_ROWS);

      await tx.execute(sql`
          insert into public.transaction_tags (space_id, transaction_id, tag_id)
          select ${personas.owner.spaceId}::uuid, t.id, ${tag.id}::uuid
          from public.transactions t
          where t.space_id = ${personas.owner.spaceId}::uuid
            and t.account_id = ${accountA}::uuid
          order by t.effective_date desc, t.id desc
          limit 200
        `);

      await tx.execute(sql`
          insert into public.transactions (
            space_id,
            account_id,
            booked_date,
            amount_minor,
            currency,
            status,
            kind,
            flow_type,
            raw_description,
            manual
          )
          select
            ${personas.other.spaceId}::uuid,
            ${otherAccount}::uuid,
            date '2025-01-01' + ((g - 1) % 250),
            (-g * 100)::bigint,
            'GBP',
            'posted',
            'standard',
            'discretionary_irregular',
            'OTHER PERSONA MERCHANT LONDON CARD',
            true
          from generate_series(1, ${OTHER_SPACE_ROWS}) as g
        `);

      const insertedFixtureTxns = await countTableRows(
        tx,
        sql`select count(*)::int as cnt from public.transactions where account_id in (${accountA}::uuid, ${accountB}::uuid, ${otherAccount}::uuid)`,
      );
      expect(insertedFixtureTxns).toBe(OWNER_TOTAL_ROWS + OTHER_SPACE_ROWS);

      const sampleTxnA = await readSampleTransactionId(tx, accountA);
      const sampleTxnB = await readSampleTransactionId(tx, accountB);
      const sampleTxnOther = await readSampleTransactionId(tx, otherAccount);
      const trackedBroadcastIds: FixtureBroadcastIds = {
        ownerTopic,
        otherTopic,
        walletA: seededA.walletId,
        walletB: seededB.walletId,
        walletOther: seededOther.walletId,
        accountA,
        accountB,
        otherAccount,
        batchId: batch.id,
        tagId: tag.id,
        sampleTxnA,
        sampleTxnB,
        sampleTxnOther,
      };
      expect(await countFixtureBroadcasts(tx, trackedBroadcastIds)).toBe(211);

      expect(ACCOUNT_A_ROWS).toBeGreaterThanOrEqual(OWNER_TOTAL_ROWS / 5);
      expect(ACCOUNT_B_ROWS).toBeGreaterThanOrEqual(OWNER_TOTAL_ROWS / 5);

      await tx.execute(sql`analyze public.transactions`);

      const stats: TimingStats[] = [];
      const extraTimings: Record<string, { medianMs: number; maxMs: number; items: number }> = {};

      await inRole(tx, { role: "authenticated", userId: personas.owner.userId }, async (authTx) => {
        const oneRow = await helper.countStatements(() =>
          listTransactions(authTx, personas.owner.spaceId, { limit: 1 }),
        );
        const fullPage = await helper.countStatements(() =>
          listTransactions(authTx, personas.owner.spaceId, { limit: 200 }),
        );
        expect(oneRow.statements).toBe(1);
        expect(fullPage.statements).toBe(1);
        expect(oneRow.result.items).toHaveLength(1);
        expect(fullPage.result.items).toHaveLength(200);

        const allCursors = await findCursorsByWalking(authTx, personas.owner.spaceId, undefined);
        expect(allCursors.totalRows).toBe(beforeOwnerVisible + OWNER_TOTAL_ROWS);
        const acctCursors = await findCursorsByWalking(authTx, personas.owner.spaceId, {
          accountId: accountA,
        });
        expect(acctCursors.totalRows).toBe(ACCOUNT_A_ROWS);
        const dateCursors = await findCursorsByWalking(authTx, personas.owner.spaceId, dateRange);
        expect(dateCursors.totalRows).toBe(beforeOwnerDateRange + 21_400);

        const pinned: Array<{
          name: string;
          position: PagePosition;
          opts: ListTransactionsOptions;
        }> = [
          { name: "none:first", position: "first", opts: { limit: 200 } },
          {
            name: "none:middle",
            position: "middle",
            opts: { cursor: allCursors.middleCursor, limit: 200 },
          },
          {
            name: "none:last",
            position: "last",
            opts: { cursor: allCursors.lastPageCursor, limit: 200 },
          },
          {
            name: "account:first",
            position: "first",
            opts: { filters: { accountId: accountA }, limit: 200 },
          },
          {
            name: "account:middle",
            position: "middle",
            opts: {
              filters: { accountId: accountA },
              cursor: acctCursors.middleCursor,
              limit: 200,
            },
          },
          {
            name: "account:last",
            position: "last",
            opts: {
              filters: { accountId: accountA },
              cursor: acctCursors.lastPageCursor,
              limit: 200,
            },
          },
          {
            name: "dateRange:first",
            position: "first",
            opts: { filters: dateRange, limit: 200 },
          },
          {
            name: "dateRange:middle",
            position: "middle",
            opts: {
              filters: dateRange,
              cursor: dateCursors.middleCursor,
              limit: 200,
            },
          },
          {
            name: "dateRange:last",
            position: "last",
            opts: {
              filters: dateRange,
              cursor: dateCursors.lastPageCursor,
              limit: 200,
            },
          },
        ];

        for (const entry of pinned) {
          stats.push(
            await measureListShape(
              authTx,
              personas.owner.spaceId,
              entry.name,
              entry.position,
              entry.opts,
            ),
          );
        }

        extraTimings.currency = await measureSampled(1, EXTRA_FILTER_CALLS, async () => {
          const r = await listTransactions(authTx, personas.owner.spaceId, {
            filters: { currency: "EUR" },
            limit: TRANSACTIONS_LIST_MAX_LIMIT,
          });
          return r.items.length;
        });
        extraTimings.status = await measureSampled(1, EXTRA_FILTER_CALLS, async () => {
          const r = await listTransactions(authTx, personas.owner.spaceId, {
            filters: { status: "pending" },
            limit: TRANSACTIONS_LIST_MAX_LIMIT,
          });
          return r.items.length;
        });
        extraTimings.kind = await measureSampled(1, EXTRA_FILTER_CALLS, async () => {
          const r = await listTransactions(authTx, personas.owner.spaceId, {
            filters: { kind: "transfer" },
            limit: TRANSACTIONS_LIST_MAX_LIMIT,
          });
          return r.items.length;
        });
        extraTimings.flowType = await measureSampled(1, EXTRA_FILTER_CALLS, async () => {
          const r = await listTransactions(authTx, personas.owner.spaceId, {
            filters: { flowType: "essential_regular" },
            limit: TRANSACTIONS_LIST_MAX_LIMIT,
          });
          return r.items.length;
        });
        extraTimings.tag = await measureSampled(1, EXTRA_FILTER_CALLS, async () => {
          const r = await listTransactions(authTx, personas.owner.spaceId, {
            filters: { tagId: tag.id },
            limit: TRANSACTIONS_LIST_MAX_LIMIT,
          });
          return r.items.length;
        });
        extraTimings.importBatch = await measureSampled(1, EXTRA_FILTER_CALLS, async () => {
          const r = await listTransactions(authTx, personas.owner.spaceId, {
            filters: { importBatchId: batch.id },
            limit: TRANSACTIONS_LIST_MAX_LIMIT,
          });
          return r.items.length;
        });
        extraTimings.amountRange = await measureSampled(1, EXTRA_FILTER_CALLS, async () => {
          const r = await listTransactions(authTx, personas.owner.spaceId, {
            filters: { amountMinMinor: -2000, amountMaxMinor: 2000 },
            limit: TRANSACTIONS_LIST_MAX_LIMIT,
          });
          return r.items.length;
        });
        extraTimings.searchFts = await measureSampled(1, EXTRA_SEARCH_CALLS, async () => {
          const r = await searchTransactions(authTx, personas.owner.spaceId, {
            query: "waitrose",
            limit: TRANSACTIONS_LIST_MAX_LIMIT,
          });
          expect(r.matchMode).toBe("fts");
          return r.items.length;
        });
        extraTimings.searchTrgm = await measureSampled(1, EXTRA_SEARCH_CALLS, async () => {
          const r = await searchTransactions(authTx, personas.owner.spaceId, {
            query: "supermrket",
            limit: TRANSACTIONS_LIST_MAX_LIMIT,
          });
          expect(r.matchMode).toBe("trgm");
          return r.items.length;
        });
        expect(extraTimings.searchFts.medianMs).toBeLessThan(MAX_MEDIAN_MS);
        expect(extraTimings.searchTrgm.medianMs).toBeLessThan(MAX_MEDIAN_MS);
        extraTimings.searchFtsEveryRow = await measureSampled(1, EXTRA_SEARCH_CALLS, async () => {
          const r = await searchTransactions(authTx, personas.owner.spaceId, {
            query: "card",
            limit: TRANSACTIONS_LIST_MAX_LIMIT,
          });
          expect(r.matchMode).toBe("fts");
          return r.items.length;
        });
        expect(extraTimings.searchFtsEveryRow.maxMs).toBeLessThan(MAX_EVERY_ROW_SEARCH_MS);

        const searchFirst = await searchTransactions(authTx, personas.owner.spaceId, {
          query: "card",
          filters: { accountId: accountA },
          limit: TRANSACTIONS_LIST_MAX_LIMIT,
        });
        const searchSecond = await searchTransactions(authTx, personas.owner.spaceId, {
          query: "card",
          filters: { accountId: accountA },
          limit: TRANSACTIONS_LIST_MAX_LIMIT,
          cursor: searchFirst.nextCursor ?? undefined,
        });
        const expectedOrder = await authTx.execute(sql`
          select id::text as id from public.transactions
          where account_id = ${accountA}::uuid
          order by effective_date desc, id desc
          limit ${2 * TRANSACTIONS_LIST_MAX_LIMIT}
        `);
        expect([...searchFirst.items, ...searchSecond.items].map((row) => row.id)).toEqual(
          expectedOrder.map((row) => String(row.id)),
        );
      });

      const owner: TestRole = { role: "authenticated", userId: personas.owner.userId };
      const underRls = await helper.capturePlans(tx, () =>
        inRole(tx, owner, (roleTx) =>
          roleTx.execute(sql`
            select id from public.transactions
            where space_id = ${personas.owner.spaceId}::uuid
              and raw_description operator(extensions.%>) 'supermrket'
          `),
        ),
      );
      expect(underRls.result).toHaveLength(1);
      expect(scansOfTransactions(underRls.plans).relationNodes.length).toBeGreaterThan(0);
      expect(scansOfTransactions(underRls.plans).indexes).not.toContain(
        "transactions_raw_description_trgm_idx",
      );
      await tx.execute(sql`grant sumdoor_service to postgres with set true, inherit false`);
      const searchPlans = [
        ...(await checkSearchPlans(tx, personas.owner.spaceId, owner)),
        ...(await checkSearchPlans(tx, personas.owner.spaceId, { role: "sumdoor_service" })),
      ];

      const summary = {
        loadMs: Number(loadMs.toFixed(1)),
        broadcastMessages,
        pinned: stats.map((s) => ({
          shape: s.shape,
          medianMs: Number(s.medianMs.toFixed(2)),
          maxMs: Number(s.maxMs.toFixed(2)),
          items: s.items,
          next: s.nextCursorPresent,
          indexes: s.indexes,
        })),
        extra: Object.fromEntries(
          Object.entries(extraTimings).map(([k, v]) => [
            k,
            {
              medianMs: Number(v.medianMs.toFixed(2)),
              maxMs: Number(v.maxMs.toFixed(2)),
              items: v.items,
            },
          ]),
        ),
        searchPlans,
      };
      process.stdout.write(`B07_S5_TIMING_SUMMARY ${JSON.stringify(summary)}\n`);
      return trackedBroadcastIds;
    });

    const remainingTxns = await helper.withRolledBackTransaction((tx) =>
      countTableRows(
        tx,
        sql`select count(*)::int as cnt from public.transactions where account_id in (${fixtureIds.accountA}::uuid, ${fixtureIds.accountB}::uuid, ${fixtureIds.otherAccount}::uuid)`,
      ),
    );
    const remainingAccounts = await helper.withRolledBackTransaction((tx) =>
      countTableRows(
        tx,
        sql`select count(*)::int as cnt from public.accounts where id in (${fixtureIds.accountA}::uuid, ${fixtureIds.accountB}::uuid, ${fixtureIds.otherAccount}::uuid)`,
      ),
    );
    const remainingBroadcasts = await helper.withRolledBackTransaction((tx) =>
      countFixtureBroadcasts(tx, fixtureIds),
    );
    expect(remainingTxns).toBe(0);
    expect(remainingAccounts).toBe(0);
    expect(remainingBroadcasts).toBe(0);
  }, 180_000);
});
