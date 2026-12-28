import { deriveFlowType } from "@sumdoor/categories";
import { getAccountById, moveAccountHistoryEarlier } from "@sumdoor/db/queries/accounts";
import type { Db } from "@sumdoor/db/queries/db";
import {
  findCompletedImportBatchBySha256,
  type ImportBatchRow,
  updateImportBatch,
} from "@sumdoor/db/queries/import-batches";
import { failImport, importCurrencies, lockImport, startImport } from "@sumdoor/db/queries/imports";
import {
  insertTransactions,
  type NewTransaction,
  TRANSACTIONS_INSERT_ROWS_PER_STATEMENT,
} from "@sumdoor/db/queries/transactions";
import { batchMapping, type ImportRow, parseImport, replayCsv } from "@sumdoor/import";
import type { TaskPayload } from "@sumdoor/jobs";
import { snapshotDate, snapshotKey } from "@sumdoor/ledger/balances";
import { fingerprint } from "@sumdoor/ledger/fingerprint";

import { today } from "../../../api/today";
import { timeZone } from "../../access/read-contracts";
import type { ExplicitJobContext, RecordEvents } from "../../jobs/context";
import { snapshotBaseOfRows } from "../fx";
import {
  FILE_BYTES,
  fileHash,
  IMPORT_ROW,
  RANGE_BYTES,
  RANGE_OUTPUT,
  READ_FILE,
} from "../import-contract";

export { IMPORT_DURATION_SECONDS } from "../import-contract";

type Payload = TaskPayload<"ledger.import_csv">;
const noChanges = { imported: 0, skipped: 0, invalid: 0 };

export async function endUnfinishedRun({ importBatchId }: Payload, ctx: ExplicitJobContext) {
  await ctx.withTransaction((db) => failImport(db, importBatchId));
}

async function bufferFile(batchId: string, ctx: ExplicitJobContext) {
  const bytes = Buffer.alloc(FILE_BYTES);
  let offset = 0;
  while (offset < FILE_BYTES) {
    ctx.signal.throwIfAborted();
    const length = Math.min(RANGE_BYTES, FILE_BYTES - offset);
    const response = RANGE_OUTPUT.parse(await ctx.callApi(READ_FILE, { batchId, offset, length }));
    const range = Buffer.from(response.file, "base64");
    if (!range.length || range.length > length || range.toString("base64") !== response.file)
      throw new Error("Invalid import range");
    bytes.set(range, offset);
    offset += range.length;
    if (response.nextOffset === null) return bytes.subarray(0, offset);
    if (response.nextOffset !== offset) throw new Error("Invalid import offset");
  }
  throw new Error("Import file too large");
}

async function insertChunk(db: Db, batch: ImportBatchRow, rows: readonly ImportRow[]) {
  const { spaceId, accountId, id: importBatchId } = batch;
  const snapshots = await snapshotBaseOfRows(
    db,
    spaceId,
    rows.map((row) => ({ ...row, authorizedDate: null })),
  );
  const values = rows.map((row, index): NewTransaction => {
    const snapshot = snapshots[index];
    if (!snapshot) throw new Error("Missing import snapshot");
    const {
      currency,
      amountMinor,
      bookedDate,
      description,
      counterparty,
      originalAmountMinor,
      originalCurrency,
    } = row;
    return {
      ...snapshot,
      accountId,
      importBatchId,
      currency,
      amountMinor,
      bookedDate,
      rawDescription: description,
      counterpartyName: counterparty,
      originalAmountMinor,
      originalCurrency,
      status: "posted",
      manual: false,
      synthetic: false,
      fingerprint: fingerprint({ ...row, accountId }),
      flowType: deriveFlowType({
        amountMinor,
        kind: "standard",
        categoryFlowTypeDefault: null,
        series: null,
        providerCategory: null,
        providerMode: null,
        flowTypeOverride: null,
      }),
    };
  });
  return insertTransactions(db, spaceId, values);
}

async function load(
  db: Db,
  record: RecordEvents,
  batch: ImportBatchRow,
  bytes: Uint8Array,
  signal: AbortSignal,
) {
  const { id: importBatchId, spaceId, accountId, fileSha256, signage } = batch;
  if (
    batch.status !== "running" ||
    !batch.filePath ||
    fileHash(bytes) !== fileSha256 ||
    (await findCompletedImportBatchBySha256(db, spaceId, accountId, fileSha256))
  )
    throw new Error("Import unavailable");
  const account = await getAccountById(db, spaceId, accountId);
  const mapping = batchMapping.parse(batch.mapping);
  if (!account || !mapping.date_format || !mapping.decimal_separator)
    throw new Error("Incomplete import");
  const currencies = await importCurrencies(db);
  const leftOut = new Set(currencies.keys());
  leftOut.delete(account.currency);
  const loadDate = today("Etc/UTC");
  const postedIds: string[] = [];
  const invalidRows = [];
  let skipped = 0;
  let earliest: string | undefined;
  for (const file of replayCsv(bytes, mapping, TRANSACTIONS_INSERT_ROWS_PER_STATEMENT)) {
    signal.throwIfAborted();
    const parsed = parseImport(file, { mapping, currencies, leftOut, signage, loadDate });
    if (parsed.kind !== "preview") throw new Error("Invalid import mapping");
    skipped += parsed.skipped.length + parsed.omitted.length;
    for (const { line, reason } of parsed.invalid) invalidRows.push({ line, reason });
    if (!parsed.rows.length) continue;
    for (const row of parsed.rows) {
      IMPORT_ROW.parse(row);
      if (!earliest || row.bookedDate < earliest) earliest = row.bookedDate;
    }
    postedIds.push(...(await insertChunk(db, batch, parsed.rows)));
  }
  signal.throwIfAborted();
  if (earliest) await moveAccountHistoryEarlier(db, spaceId, accountId, earliest);
  const rowCount = postedIds.length;
  if (
    !(await updateImportBatch(db, spaceId, importBatchId, {
      rowCount,
      invalidRows,
      status: "completed",
    }))
  )
    throw new Error("Import batch missing");
  record(spaceId, [
    {
      event: "transaction.posted",
      keyParts: [importBatchId],
      payload: {
        importBatchId,
        accountIds: [accountId],
        postedIds,
        supersededIds: [],
        needsReviewIds: [],
      },
      undo: null,
    },
    {
      event: "import.completed",
      keyParts: [importBatchId],
      payload: { importBatchId, accountId, rowCount, overlapMerged: 0, postedIds },
    },
  ]);
  const date = snapshotDate(today(await timeZone(db, spaceId)), loadDate);
  signal.throwIfAborted();
  return {
    counts: { imported: rowCount, skipped, invalid: invalidRows.length },
    snapshot: { spaceId, date },
  };
}

async function importFile(id: string, ctx: ExplicitJobContext) {
  const bytes = await bufferFile(id, ctx);
  return ctx.withTransaction(async (db, record) => {
    try {
      const batch = await lockImport(db, id);
      if (!batch) throw new Error("Missing import");
      if (batch.status === "completed") return null;
      return await load(db, record, batch, bytes, ctx.signal);
    } finally {
      bytes.fill(0);
    }
  });
}

export async function run(payload: Payload, ctx: ExplicitJobContext) {
  const { importBatchId } = payload;
  try {
    const batch = await ctx.withTransaction(async (db) => {
      const row = await lockImport(db, importBatchId);
      if (row?.status === "pending") return startImport(db, row.id);
      return row;
    });
    if (!batch || batch.status === "failed") throw new Error("Import unavailable");
    if (batch.status === "completed") return noChanges;
    const result = await importFile(importBatchId, ctx);
    if (!result) return noChanges;
    const { counts, snapshot } = result;
    await ctx.triggerTask("ledger.snapshot_balances", snapshot, {
      idempotencyKey: snapshotKey(snapshot.spaceId, importBatchId),
    });
    ctx.log.info({ event: "ledger.import_csv.completed", ids: { importBatchId, ...counts } });
    return counts;
  } catch {
    try {
      await endUnfinishedRun(payload, ctx);
    } catch {
      ctx.log.error({ event: "ledger.import_csv.end_not_written", ids: { importBatchId } });
    }
    throw new Error("CSV import failed");
  }
}
