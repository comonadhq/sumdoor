import { getAccountById } from "@sumdoor/db/queries/accounts";
import type { Db } from "@sumdoor/db/queries/db";
import type { DomainEvent } from "@sumdoor/db/queries/events";
import {
  createImportBatch,
  findCompletedImportBatchBySha256,
  getImportBatchById,
  type ImportBatchRow,
} from "@sumdoor/db/queries/import-batches";
import {
  claimImportUndo,
  countImportRepeats,
  csvBatch,
  importCurrencies,
  importHistory,
  listTransactionPresets,
  lockImport,
  markImportRows,
  serializeImport,
  storeImportMapping,
} from "@sumdoor/db/queries/imports";
import { holdSpaceBaseCurrency } from "@sumdoor/db/queries/space_base_currency";
import { transactions } from "@sumdoor/db/schema";
import { createServerTranslator, SOURCE_LOCALE } from "@sumdoor/i18n";
import {
  batchMapping,
  callerMappingSchema,
  type CsvFile,
  type Currencies,
  CURRENCY_REASONS,
  definedMapping,
  parseImport,
  readCsv,
  type Signage,
  transactionPresetSchema,
} from "@sumdoor/import";
import { fingerprint } from "@sumdoor/ledger/fingerprint";
import type { ExtractionProvider } from "@sumdoor/llm";
import { and, eq } from "drizzle-orm";
import { z } from "zod";

import { doorError } from "../../api/errors";
import { today } from "../../api/today";
import { NO_CURRENCY } from "./accounts";
import { statementOverlaps } from "./duplicates";
import {
  type BATCH,
  type CREATE,
  FILE_BYTES,
  fileHash,
  type IMPORT_UNDONE,
  type IMPORTS_READ,
  importStatus,
  MAX_CSV_BASE64_LENGTH,
  type PREVIEW,
  type PROPOSE,
  REVIEWED_ROW,
} from "./import-contract";
import { matchesPreset, proposeMapping as propose } from "./import-mapping";
import { downloadImport, importPath, uploadImport } from "./import-storage";
import { lockPurchaseCredits, refundRefusal } from "./refund-history";
import { refreshPurchaseCredits } from "./refunds";
import { triggerSnapshot, type WriteHooks } from "./snapshot-trigger";

export { importSpace } from "@sumdoor/db/queries/imports";

const t = createServerTranslator({ locale: SOURCE_LOCALE, namespace: "imports" });
const storedMapping = batchMapping.extend({ signage_pending: z.literal(true).optional() });

type Input = z.output<typeof BATCH>;
type Mapping = z.output<typeof CREATE>["mapping"];
const bad = (reason: string) => doorError({ code: "BAD_REQUEST", reason });
const conflict = (reason: string) => doorError({ code: "CONFLICT", reason });
const forbidden = () => doorError({ code: "FORBIDDEN" });

function decode(file: string) {
  if (file.length > MAX_CSV_BASE64_LENGTH) throw bad("file: too large");
  const bytes = Buffer.from(file, "base64");
  if (bytes.length > FILE_BYTES) throw bad("file: too large");
  if (bytes.toString("base64") !== file) throw bad("file: invalid base64");
  return bytes;
}

async function catalogue(db: Db) {
  const currencies = await importCurrencies(db);
  const presets = transactionPresetSchema(currencies)
    .array()
    .parse(await listTransactionPresets(db));
  return { currencies, presets };
}

export async function proposeMapping(
  db: Db,
  input: z.output<typeof PROPOSE>,
  provider?: ExtractionProvider | null,
) {
  const bytes = decode(input.file);
  const options = await catalogue(db);
  const result = await propose(bytes, {
    ...options,
    mapping: input.mapping && columnsOf(input.mapping),
    provider,
  });
  if (result.kind === "refused") {
    if (result.reason === "empty_file") return { state: "empty" } as const;
    if (result.reason === "unavailable")
      throw doorError({ code: "SERVICE_UNAVAILABLE", reason: "mapping_unavailable" });
    throw bad(result.reason);
  }
  const { header, mapping, source, currencies } = result;
  return { state: "ready", data: { header, mapping, source, currencies } } as const;
}

function columnsOf({
  header_line: _line,
  encoding: _encoding,
  delimiter: _delimiter,
  preset: _preset,
  ...columns
}: Mapping) {
  return definedMapping(columns);
}

function checkedFile(file: CsvFile, currencies: Currencies, input: Mapping) {
  const columns = columnsOf(input);
  const options = { currencies, loadDate: today("Etc/UTC") };
  if (file.preset && matchesPreset(file.preset, columns)) {
    const parsed = parseImport(file, options);
    if (parsed.kind === "refused") throw bad(parsed.reason);
    return { file, options, parsed };
  }
  if (columns.currency_code && !currencies.has(columns.currency_code))
    throw bad("currency_unknown");
  const checked = callerMappingSchema(file.header, currencies).safeParse(columns);
  if (!checked.success) throw bad("invalid_mapping");
  const manual = { ...options, mapping: checked.data };
  const parsed = parseImport(file, manual);
  if (parsed.kind === "refused") throw bad(parsed.reason);
  return { file, options: manual, parsed };
}

type Checked = ReturnType<typeof checkedFile>;

function forAccount({ file, options, parsed }: Checked, currency: string, signage?: Signage) {
  if (!parsed.currencies.includes(currency)) throw bad("targets: currency mismatch");
  const leftOut = new Set(parsed.currencies.filter((code) => code !== currency));
  const detected = leftOut.size ? parseImport(file, { ...options, leftOut }) : parsed;
  if (detected.kind === "refused") throw bad(detected.reason);
  const sign = signage ?? detected.signage ?? "outflow_negative";
  const chosen =
    sign === detected.signage
      ? detected
      : parseImport(file, { ...options, leftOut, signage: sign });
  if (chosen.kind === "refused") throw bad(chosen.reason);
  const choices =
    signage === undefined
      ? detected.choices
      : detected.choices.filter((choice) => choice !== "signage");
  return { ...chosen, choices, signage: sign };
}

async function previewOf(
  db: Db,
  batch: ImportBatchRow,
  parsed: ReturnType<typeof forAccount>,
): Promise<z.output<typeof PREVIEW>> {
  const rows = parsed.kind === "preview" ? parsed.rows : [];
  const invalid = parsed.kind === "preview" ? parsed.invalid : [];
  const duplicateCount = await countImportRepeats(
    db,
    batch.spaceId,
    batch.accountId,
    rows.map((row) => ({
      bookedDate: row.bookedDate,
      fingerprint: fingerprint({ ...row, accountId: batch.accountId }),
    })),
  );
  const omitted = CURRENCY_REASONS.flatMap((reason) => {
    const count = parsed.omitted.filter((row) => row.reason === reason).length;
    return count ? [{ reason, count }] : [];
  });
  return {
    state: "ready",
    data: {
      rows,
      invalid,
      duplicateCount,
      overlaps: await statementOverlaps(db, batch, rows),
      omitted,
      status: importStatus(batch),
      row_count: batch.rowCount,
      invalid_row_count: Array.isArray(batch.invalidRows) ? batch.invalidRows.length : 0,
      mapping: parsed.mapping,
      source: parsed.mapping.preset ?? "caller",
      signage: parsed.signage,
      choices: parsed.choices,
      signageNeedsChoice: parsed.choices.includes("signage"),
    },
  };
}

async function checkFile(db: Db, spaceId: string, accountId: string, sha: string) {
  if (await findCompletedImportBatchBySha256(db, spaceId, accountId, sha))
    throw conflict("file_already_imported");
}

function eventOf(event: "import.created" | "import.requested", batch: ImportBatchRow): DomainEvent {
  return {
    event,
    keyParts: [batch.id],
    payload: { importBatchId: batch.id, accountId: batch.accountId },
    undo: null,
  };
}

export async function create(
  db: Db,
  spaceId: string,
  input: z.output<typeof CREATE>,
  uploads: string[],
) {
  const bytes = decode(input.file);
  const { currencies, presets } = await catalogue(db);
  const file = readCsv(bytes, presets);
  if (file.kind === "refused") throw bad(file.reason);
  const checked = checkedFile(file, currencies, input.mapping);
  const codes = checked.parsed.currencies;
  if (!codes.length && checked.parsed.omitted.some((row) => row.reason === "currency_unknown"))
    throw bad("currency_unknown");
  if (
    codes.length !== input.targets.length ||
    !codes.every((code) => input.targets.some((t) => t.currency === code))
  )
    throw bad("targets: name every currency once");
  const fileSha256 = fileHash(bytes);
  const picks = [];
  for (const { accountId, currency } of input.targets) {
    if (accountId === null) continue;
    const account = await getAccountById(db, spaceId, accountId);
    if (!account) throw forbidden();
    if (account.currency === NO_CURRENCY || account.currency !== currency)
      throw bad("targets: currency mismatch");
    const parsed = forAccount(checked, currency, input.signage);
    picks.push({ accountId: account.id, currency, parsed });
  }
  if (!picks.length) throw bad("targets: choose an Account");
  for (const { accountId } of [...picks].sort((a, b) => a.accountId.localeCompare(b.accountId))) {
    await serializeImport(db, accountId, fileSha256);
    await checkFile(db, spaceId, accountId, fileSha256);
  }
  const batches = [];
  const events = [];
  for (const { accountId, currency, parsed } of picks) {
    const id = crypto.randomUUID();
    const filePath = importPath(spaceId, id);
    const batch = await createImportBatch(db, spaceId, {
      id,
      accountId,
      source: "csv",
      filePath,
      fileSha256,
      mapping:
        input.signage === undefined && parsed.choices.includes("signage")
          ? { ...parsed.mapping, signage_pending: true }
          : parsed.mapping,
      signage: parsed.signage,
    });
    if (!batch) throw forbidden();
    const preview = await previewOf(db, batch, parsed);
    await uploadImport(filePath, bytes);
    uploads.push(filePath);
    batches.push({ id, accountId, currency, preview });
    events.push(eventOf("import.created", batch));
  }
  return { batches, events };
}

export async function batchSpace(db: Db, { id }: Input) {
  return (await csvBatch(db, id))?.spaceId;
}

async function parseBatch(db: Db, batch: ImportBatchRow, input: Input) {
  const bytes = await downloadImport(batch);
  const { currencies, presets } = await catalogue(db);
  const { signage_pending, ...stored } = storedMapping.parse(batch.mapping);
  const file = readCsv(bytes, presets, stored);
  if (file.kind === "refused") throw bad(file.reason);
  const account = await getAccountById(db, batch.spaceId, batch.accountId);
  if (!account) throw forbidden();
  return forAccount(
    checkedFile(file, currencies, input.mapping ?? stored),
    account.currency,
    input.signage ?? (signage_pending ? undefined : batch.signage),
  );
}

export async function preview(db: Db, spaceId: string, input: Input) {
  const batch = await csvBatch(db, input.id);
  if (!batch || batch.spaceId !== spaceId) throw forbidden();
  return previewOf(db, batch, await parseBatch(db, batch, input));
}

export async function confirm(db: Db, spaceId: string, input: Input) {
  const batch = await lockImport(db, input.id);
  if (!batch || batch.spaceId !== spaceId) throw forbidden();
  if (batch.status !== "pending") throw conflict("import_not_pending");
  if (!batch.filePath) throw conflict("file_removed");
  await checkFile(db, spaceId, batch.accountId, batch.fileSha256);
  const parsed = await parseBatch(db, batch, input);
  if (parsed.kind === "choice") throw bad("ambiguous_columns");
  if (parsed.choices.includes("signage") && !input.signage) throw bad("signage_required");
  if (!(await storeImportMapping(db, spaceId, batch.id, parsed.mapping, parsed.signage)))
    throw conflict("import_not_pending");
  return {
    id: batch.id,
    event: eventOf("import.requested", batch),
    idempotencyKey: `ledger.import_csv:${batch.id}:${batch.fileSha256}`,
  };
}

export async function listImports(db: Db, spaceId: string): Promise<z.output<typeof IMPORTS_READ>> {
  const batches = await importHistory(db, spaceId);
  if (batches.length === 0) return { state: "empty" };
  return {
    state: "ready",
    data: batches.map(({ startedAt, status, undoneAt, createdAt, ...batch }) => ({
      ...batch,
      status: importStatus({ status, startedAt }),
      undone_at: undoneAt === null ? null : new Date(undoneAt).toISOString(),
      created_at: new Date(createdAt).toISOString(),
    })),
  };
}

export function reviewImportRows(rows: readonly unknown[]) {
  const softDeletedIds: string[] = [];
  const keptForReview: z.output<typeof IMPORT_UNDONE>["keptForReview"] = [];
  for (const row of rows) {
    const { id, reason } = REVIEWED_ROW.parse(row);
    if (reason === null) softDeletedIds.push(id);
    else keptForReview.push({ id, reason });
  }
  return { softDeletedIds, keptForReview };
}

export function undoImport(...args: Parameters<typeof undoBatch>) {
  return undoBatch(...args).catch((error: unknown) => {
    throw doorError(refundRefusal(error).refusal);
  });
}

async function undoBatch(
  db: Db,
  spaceId: string,
  id: string,
  confirmEffect: (effect: string) => void,
  hooks: WriteHooks,
) {
  await holdSpaceBaseCurrency(db, spaceId);
  const batch = await getImportBatchById(db, spaceId, id);
  if (!batch) throw forbidden();
  if (batch.undoneAt !== null) throw conflict("already_undone");
  if (batch.status !== "completed") throw conflict("import_not_completed");
  confirmEffect(t("undo.effect"));
  const undoneAt = new Date(Date.now()).toISOString();
  if (!(await claimImportUndo(db, spaceId, batch.id, undoneAt))) throw conflict("already_undone");

  const targets = await db
    .select({ id: transactions.id })
    .from(transactions)
    .where(and(eq(transactions.spaceId, spaceId), eq(transactions.importBatchId, batch.id)));
  const locked = await lockPurchaseCredits(
    db,
    spaceId,
    targets.map((row) => row.id),
  );
  const rows = await markImportRows(db, spaceId, batch.id, undoneAt);
  const { softDeletedIds, keptForReview } = reviewImportRows(rows);
  const derived = await refreshPurchaseCredits(db, spaceId, softDeletedIds, locked);
  await triggerSnapshot(db, spaceId, hooks);
  const event: DomainEvent = {
    event: "import.undone",
    keyParts: [batch.id],
    payload: {
      importBatchId: batch.id,
      softDeletedIds,
      keptForReviewIds: keptForReview.map((row) => row.id),
    },
    undo: {
      op: "import.restore",
      importBatchId: batch.id,
      undoneAt,
      transactionIds: softDeletedIds,
    },
  };
  return {
    result: { id: batch.id, undone_at: undoneAt, softDeletedIds, keptForReview },
    events: [event, ...derived],
  };
}
