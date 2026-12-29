import type { Db } from "@sumdoor/db/queries/db";
import {
  canUploadExport,
  exportBatch,
  requestExport,
  runningExport,
  visibleExportIds,
} from "@sumdoor/db/queries/exports";
import { currencyExponents } from "@sumdoor/db/queries/fx_snapshots";
import {
  listTransactions,
  searchTransactions,
  TRANSACTIONS_LIST_MAX_LIMIT,
} from "@sumdoor/db/queries/transactions";
import { EXPORT_DELIMITERS, type ExportDelimiter } from "@sumdoor/db/vocabularies";
import { minorToDecimal } from "@sumdoor/ledger/money";
import { Zip, ZipDeflate, ZipPassThrough } from "fflate";
import { z } from "zod";

import { categoriesByIds, matchingPrivateNames } from "../enrichment/read-contracts";
import { refused } from "./accounts";
import { exportDeadline } from "./export-contract";
import { vault } from "./export-storage";
import { TRANSACTIONS_QUERY, TRANSACTIONS_SEARCH_QUERY } from "./transactions";

// B09/S7, Export files and Open question 7.
const MAX_ROWS = 50_000;
const BATCH_SIZE = 100;
const MAX_ZIP_BYTES = 50 * 1024 * 1024;
const separators = { comma: ",", semicolon: ";", tab: "\t" } satisfies Record<
  ExportDelimiter,
  string
>;

const { cursor: _cursor, limit: _limit, ...filterFields } = TRANSACTIONS_QUERY.shape;
const FILTER = z
  .strictObject({ ...filterFields, query: TRANSACTIONS_SEARCH_QUERY.shape.query.optional() })
  .refine(
    ({ query: _query, ...filters }) => TRANSACTIONS_QUERY.safeParse(filters).success,
    "Invalid Transaction range",
  );

export const EXPORT_INPUT = z
  .strictObject({
    ids: z.array(z.guid()).min(1).max(TRANSACTIONS_LIST_MAX_LIMIT).optional(),
    filter: FILTER.optional(),
    delimiter: z.enum(EXPORT_DELIMITERS).default("comma"),
  })
  .refine(
    (input) => (input.ids === undefined) !== (input.filter === undefined),
    "Choose ids or filter",
  );

export async function selectExport(db: Db, spaceId: string, input: z.output<typeof EXPORT_INPUT>) {
  let ids: string[];
  if (input.ids) {
    const requested = [...new Set(input.ids.map((id) => id.toLowerCase()))];
    ids = await visibleExportIds(db, spaceId, requested);
    if (ids.length !== requested.length) return refused({ code: "FORBIDDEN" });
  } else {
    if (!input.filter) return refused({ code: "BAD_REQUEST", reason: "selection_required" });
    const { query, ...filters } = input.filter;
    const found = new Set<string>();
    let cursor: string | undefined;
    do {
      const options = { filters, cursor, limit: TRANSACTIONS_LIST_MAX_LIMIT };
      const page =
        query === undefined
          ? await listTransactions(db, spaceId, options)
          : await searchTransactions(db, spaceId, { ...options, query, matchingPrivateNames });
      for (const { id } of page.items) found.add(id);
      if (found.size > MAX_ROWS)
        return refused({ code: "CONFLICT", reason: "selection_too_large" });
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
    if (!found.size) return refused({ code: "CONFLICT", reason: "nothing_to_export" });
    ids = [...found];
  }
  const { id, kind } = await requestExport(db, spaceId, ids, input.delimiter);
  return { ok: true, id, kind } as const;
}

const columns = [
  "id",
  "effective_date",
  "booked_date",
  "authorized_date",
  "account_id",
  "account_name",
  "display_name",
  "raw_description",
  "counterparty_name",
  "amount_minor",
  "amount",
  "currency",
  "original_amount_minor",
  "original_amount",
  "original_currency",
  "base_amount_minor",
  "base_amount",
  "base_currency",
  "fx_rate",
  "fx_rate_date",
  "status",
  "kind",
  "flow_type",
  "category",
  "tags",
  "notes",
  "splits",
  "attachments",
  "manual",
  "synthetic",
] as const;
type Column = (typeof columns)[number];
type Row = Awaited<ReturnType<typeof exportBatch>>[number];
type FileName = { path: string | null; kind: Row["attachments"][number]["kind"] };

function fileRow(
  row: Row,
  files: FileName[],
  categories: ReadonlyMap<string, string>,
  exponents: ReadonlyMap<string, number>,
) {
  function decimal(minor: number | null, code: string | null) {
    if (minor === null) return null;
    const exponent = code === null ? undefined : exponents.get(code);
    if (exponent === undefined) throw new Error("Missing export currency exponent");
    return minorToDecimal(minor, exponent);
  }
  const name = (id: string | null) => (id === null ? null : (categories.get(id) ?? null));
  const hasBase = row.amountMinor !== null && row.baseAmountMinor !== null;
  return {
    id: row.id,
    effective_date: row.effectiveDate,
    booked_date: row.bookedDate,
    authorized_date: row.authorizedDate,
    account_id: row.accountId,
    account_name: row.accountName,
    display_name: row.displayName,
    raw_description: row.rawDescription,
    counterparty_name: row.counterpartyName,
    amount_minor: row.amountMinor,
    amount: decimal(row.amountMinor, row.currency),
    currency: row.currency,
    original_amount_minor: row.originalAmountMinor,
    original_amount: decimal(row.originalAmountMinor, row.originalCurrency),
    original_currency: row.originalCurrency,
    base_amount_minor: hasBase ? row.baseAmountMinor : null,
    base_amount: hasBase ? decimal(row.baseAmountMinor, row.baseCurrency) : null,
    base_currency: hasBase ? row.baseCurrency : null,
    fx_rate: hasBase ? row.fxRate : null,
    fx_rate_date: hasBase ? row.fxRateDate : null,
    status: row.status,
    kind: row.kind,
    flow_type: row.flowType,
    category: name(row.categoryId),
    tags: row.tags,
    notes: row.notes,
    splits: row.splits.map((part) => ({
      amount_minor: part.amountMinor,
      amount: decimal(part.amountMinor, part.currency),
      currency: part.currency,
      category: name(part.categoryId),
      flow_type: part.flowType,
      note: part.note,
    })),
    attachments: files,
    manual: row.manual,
    synthetic: row.synthetic,
  } satisfies Record<Column, unknown>;
}

const numericText = new Set<Column>(["amount", "original_amount", "base_amount", "fx_rate"]);
function csvLine(row: ReturnType<typeof fileRow>, separator: string) {
  return (
    columns
      .map((key) => {
        const value = row[key];
        if (value === null) return "";
        let text = Array.isArray(value) ? JSON.stringify(value) : String(value);
        if (typeof value === "string" && !numericText.has(key) && /^[=+\-@\t\r]/.test(text))
          text = "'" + text;
        return text.includes(separator) || /["\r\n]/.test(text)
          ? '"' + text.replaceAll('"', '""') + '"'
          : text;
      })
      .join(separator) + "\r\n"
  );
}

export async function buildExport(db: Db, exportId: string, caller?: AbortSignal) {
  caller?.throwIfAborted();
  const job = await runningExport(db, exportId);
  if (!job?.transactionIds || !job.path || job.kind !== "transactions")
    throw new Error("Export unavailable");
  const remaining = exportDeadline(job.createdAt) - Date.now();
  if (remaining <= 0) throw new Error("Export unavailable");
  const deadline = AbortSignal.timeout(remaining);
  const signal = caller ? AbortSignal.any([caller, deadline]) : deadline;
  const storage = vault(signal);
  if (!storage) throw new Error("Export unavailable");
  const { spaceId } = job;
  const ids = await visibleExportIds(db, spaceId, job.transactionIds);
  const separator = separators[job.delimiter];
  const encoder = new TextEncoder();
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let size = 0;
  const zip = new Zip((error, chunk) => {
    if (error) throw error;
    size += chunk.byteLength;
    if (size > MAX_ZIP_BYTES) throw new Error("Export exceeds Storage capacity");
    chunks.push(chunk.slice());
  });
  const csv = new ZipDeflate("transactions.csv", { level: 1 });
  const json = new ZipDeflate("transactions.json", { level: 1 });
  zip.add(csv);
  zip.add(json);
  csv.push(encoder.encode(columns.join(separator) + "\r\n"));
  json.push(encoder.encode("["));
  let rowCount = 0;
  let fileBytes = 0;
  for (let i = 0; i < ids.length; i += BATCH_SIZE) {
    signal.throwIfAborted();
    const rows = await exportBatch(db, spaceId, ids.slice(i, i + BATCH_SIZE));
    const codes = new Set<string>();
    const categoryIds = new Set<string>();
    for (const row of rows) {
      for (const part of [row, ...row.splits]) {
        codes.add(part.currency);
        if (part.categoryId) categoryIds.add(part.categoryId);
      }
      if (row.baseCurrency) codes.add(row.baseCurrency);
      if (row.originalCurrency) codes.add(row.originalCurrency);
    }
    const exponents = await currencyExponents(db, codes);
    const categories = new Map(
      (await categoriesByIds(db, spaceId, [...categoryIds])).map((c) => [c.id, c.name]),
    );
    let lines = "";
    let objects = "";
    for (const row of rows) {
      const files: FileName[] = [];
      for (const { id, path, kind } of row.attachments) {
        const ext = /\.(pdf|png|jpe?g|webp)$/i.exec(path)?.[1];
        const bytes =
          ext && path === `${spaceId}/attachments/${id}.${ext}`
            ? await storage.attachment(path)
            : null;
        if (!bytes) {
          files.push({ path: null, kind });
          continue;
        }
        fileBytes += bytes.byteLength;
        if (fileBytes > MAX_ZIP_BYTES) throw new Error("Attachments exceed Storage capacity");
        const filename = `files/${id}.${ext}`;
        const file = new ZipPassThrough(filename);
        zip.add(file);
        file.push(bytes, true);
        files.push({ path: filename, kind });
      }
      const record = fileRow(row, files, categories, exponents);
      lines += csvLine(record, separator);
      objects += (rowCount === 0 ? "" : ",") + JSON.stringify(record);
      rowCount++;
    }
    csv.push(encoder.encode(lines));
    json.push(encoder.encode(objects));
  }
  csv.push(new Uint8Array(), true);
  json.push(encoder.encode("]"), true);
  zip.end();
  signal.throwIfAborted();
  if (!(await canUploadExport(db, exportId))) throw new Error("Export unavailable");
  await storage.upload(job.path, new Blob(chunks, { type: "application/zip" }));
  return { rowCount };
}
