import { createHash } from "node:crypto";

import { deriveFlowType } from "@sumdoor/categories";
import type { Db } from "@sumdoor/db/queries/db";
import type { ExtractionProvider } from "@sumdoor/llm";
import { matchingKey, normaliseDescriptor, resolveMerchant } from "@sumdoor/merchants";

import { homeCountry } from "../access/read-contracts";
import type { ExplicitJobContext, RecordedTransaction, RecordEvents } from "../jobs/context";
import {
  ENRICHMENT_BATCH_SIZE,
  type EnrichmentRow,
  enrichmentRows,
  type EnrichmentSource,
  MERCHANT_COLUMNS,
  type MerchantProposal,
  type MerchantWriter,
} from "../ledger/read-contracts";
import { confirmedMemberships } from "../recurring/read-contracts";
import { enrichmentEnabled, enrichmentProvider } from "./env";
import { type ModelCache, modelNames, sharedModelCache } from "./model";
import {
  CANDIDATE_PROCEDURE,
  type CandidateResult,
  candidateResult,
  categoriesByIds,
  categoryMappings,
  childHints,
  merchantNames,
} from "./read-contracts";

interface Dependencies {
  write: MerchantWriter;
  provider?: ExtractionProvider;
  cache?: ModelCache;
}

export function resolve(
  row: EnrichmentRow,
  spaceId: string,
  country: string | null,
  pool: CandidateResult,
) {
  return resolveMerchant(
    {
      spaceId,
      rawDescriptor: row.rawDescription,
      counterpartyName: row.counterpartyName,
      provider: row.importBatchId ? "csv" : "manual",
      providerEntityId: row.providerMerchantId,
      countryCode: row.countrySource === "provider_location" ? row.countryCode : null,
      homeCountry: country,
      amountSign: row.amountMinor !== null && row.amountMinor > 0 ? "credit" : "debit",
      mcc: row.mcc,
      locked: MERCHANT_COLUMNS.some((col) => row.lockedFields.includes(col)),
    },
    {
      merchants: pool.merchants,
      aliases: pool.aliases,
      trigramCandidates: pool.trigrams.filter((t) => t.id === row.id),
    },
  );
}

export async function categoryChoices(
  db: Db,
  spaceId: string,
  rows: readonly EnrichmentRow[],
  country: string | null,
  defaults: Map<string, string | null>,
) {
  const codes = rows.flatMap((row) => (row.providerCategory ? [row.providerCategory] : []));
  const mappings = await categoryMappings(db, { provider: "plaid_pfc_v2", codes, country });
  const salt = await categoryMappings(db, { provider: "saltedge_v6", codes, country });
  const mcc = await categoryMappings(db, {
    provider: "mcc",
    codes: rows.flatMap((row) => (row.mcc ? [row.mcc] : [])),
    country,
  });
  const selected = new Map<string, string>();
  for (const row of rows) {
    if (row.lockedFields.includes("category_id")) continue;
    const code = row.providerCategory ?? "";
    const parent =
      defaults.get(row.id) ??
      mappings.get(code)?.categoryId ??
      salt.get(code)?.categoryId ??
      mcc.get(row.mcc ?? "")?.categoryId ??
      row.categoryId;
    if (parent) selected.set(row.id, parent);
  }
  const children = await childHints(db, spaceId, country, [...new Set(selected.values())]);
  for (const row of rows) {
    const parent = selected.get(row.id);
    if (!parent) continue;
    const descriptor = normaliseDescriptor(row.rawDescription ?? "").normalized;
    const counterparty = row.counterpartyName?.toLowerCase();
    const match = children.find(
      (child) =>
        child.parentId === parent &&
        child.hints.some((hint) => {
          const key = matchingKey(hint);
          const text = hint.trim().toLowerCase();
          return (
            (key !== "" && descriptor.includes(key)) ||
            (text !== "" && counterparty?.includes(text))
          );
        }),
    );
    if (match) selected.set(row.id, match.id);
  }
  return selected;
}

type Change = Pick<MerchantProposal, "expected" | "patch">;

export async function proposals(
  db: Db,
  spaceId: string,
  changes: readonly Change[],
): Promise<MerchantProposal[]> {
  const ids = changes.flatMap(({ expected, patch }) =>
    [expected.categoryId, patch.categoryId].flatMap((id) => (id ? [id] : [])),
  );
  const categories = await categoriesByIds(db, spaceId, ids);
  const defaults = new Map(categories.map((c) => [c.id, c.flowTypeDefault]));
  const memberships = await confirmedMemberships(
    db,
    spaceId,
    changes.map(({ expected }) => expected.id),
  );
  return changes.map(({ expected, patch }) => ({
    expected,
    patch,
    flowFor: (categoryId) =>
      deriveFlowType({
        kind: expected.kind,
        flowTypeOverride: expected.flowTypeOverride,
        series: memberships.get(expected.id) ?? null,
        amountMinor: expected.amountMinor ?? 0,
        providerCategory: expected.providerCategory,
        providerMode: expected.providerMode,
        categoryFlowTypeDefault: categoryId ? (defaults.get(categoryId) ?? null) : null,
      }),
  }));
}

export class EnrichmentInputsChanged extends Error {
  constructor() {
    super("Enrichment inputs changed");
  }
}

export async function commitPage(
  db: Db,
  spaceId: string,
  keyParts: readonly [string, ...string[]],
  changes: readonly Change[],
  write: MerchantWriter,
  record: RecordEvents,
) {
  const written = await write(db, spaceId, await proposals(db, spaceId, changes));
  if (!written.ok || written.staleIds.length) throw new EnrichmentInputsChanged();
  if (!written.changed.length) return 0;
  record(spaceId, [enrichedEvent(keyParts, written.changed)]);
  return written.changed.length;
}

export function enrichedEvent(
  keyParts: readonly [string, ...string[]],
  changed: readonly EnrichmentRow[],
) {
  const resolved = changed.map((row) => ({
    id: row.id,
    merchantId: row.merchantId,
    source: row.merchantSource,
    confidence: row.merchantConfidence,
    categoryId: row.categoryId,
    flowType: row.flowType,
    countryCode: row.countryCode,
  }));
  const transactionIds = resolved.map((r) => r.id);
  const pageKey =
    transactionIds.length > ENRICHMENT_BATCH_SIZE
      ? [createHash("sha256").update(JSON.stringify(transactionIds)).digest("hex")]
      : transactionIds;
  return {
    event: "transaction.enriched",
    keyParts: [...keyParts, ...pageKey] as const,
    payload: {
      transactionIds,
      resolved,
      count: resolved.length,
      unresolvedCount: resolved.filter((r) => r.merchantId === null).length,
    },
    undo: null,
  };
}

export async function refreshCategory(
  spaceId: string,
  categoryId: string,
  correlationId: string,
  transact: RecordedTransaction<Db>,
  write: MerchantWriter,
) {
  if (!enrichmentEnabled()) return;
  let cursor: string | undefined;
  do {
    const afterId = cursor;
    cursor = await transact(async (db, record) => {
      const rows = await enrichmentRows(db, spaceId, { categoryId }, afterId);
      if (rows.length)
        await commitPage(
          db,
          spaceId,
          [categoryId, correlationId],
          rows.map((expected) => ({ expected, patch: {} })),
          write,
          record,
        );
      return rows.length === ENRICHMENT_BATCH_SIZE ? rows.at(-1)?.id : undefined;
    });
  } while (cursor);
}

export async function enrich(
  spaceId: string,
  source: Exclude<EnrichmentSource, { categoryId: string }>,
  ctx: ExplicitJobContext,
  deps: Dependencies,
) {
  const key = "transactionId" in source ? source.transactionId : source.importBatchId;
  let cursor: string | undefined;
  do {
    ctx.signal.throwIfAborted();
    const afterId = cursor;
    const { rows, country } = await ctx.withTransaction(async (db) => ({
      rows: await enrichmentRows(db, spaceId, source, afterId),
      country: await homeCountry(db, spaceId),
    }));
    if (!rows.length) return;
    const pool = candidateResult.parse(
      await ctx.callApi(CANDIDATE_PROCEDURE, {
        spaceId,
        transactionIds: rows.map((row) => row.id),
      }),
    );
    const merchants = new Map(pool.merchants.map((m) => [m.id, m]));
    const misses = new Map<string, string>();
    const defaults = new Map<string, string | null>();
    const matches = rows.map((row) => {
      const match = resolve(row, spaceId, country, pool);
      const merchant = match.resolved ? merchants.get(match.merchantId) : undefined;
      if (merchant) defaults.set(row.id, merchant.defaultCategoryId);
      if (
        !match.resolved &&
        match.reason !== "locked" &&
        !row.lockedFields.includes("display_name")
      )
        misses.set(row.id, match.tidyDescriptor);
      return { row, match, merchant };
    });
    const names = await modelNames(
      misses,
      deps.provider ?? enrichmentProvider(),
      deps.cache ?? sharedModelCache,
      ctx.log,
    );
    ctx.signal.throwIfAborted();
    await ctx.withTransaction(async (db, record) => {
      const overrides = await merchantNames(
        db,
        spaceId,
        matches.flatMap(({ merchant }) => (merchant ? [merchant.id] : [])),
      );
      const selected = await categoryChoices(db, spaceId, rows, country, defaults);
      const changes: Change[] = matches.map(({ row, match, merchant }) => {
        const suggestion = names.get(row.id);
        const displayName = merchant
          ? (overrides.get(merchant.id) ?? merchant.canonicalName)
          : (suggestion?.name ??
            (match.resolved || match.reason === "locked" ? null : match.tidyDescriptor));
        const countryCode =
          merchant?.countryCodes.length === 1 ? merchant.countryCodes[0] : undefined;
        const categoryId = selected.get(row.id);
        return {
          expected: row,
          patch: {
            merchantId: match.merchantId,
            merchantSource: suggestion ? "model" : match.source,
            merchantConfidence: suggestion?.confidence ?? match.confidence,
            ...(displayName ? { displayName } : {}),
            ...(categoryId ? { categoryId } : {}),
            ...(countryCode && row.countrySource !== "provider_location"
              ? { countryCode, countrySource: "merchant", countryConfidence: match.confidence }
              : {}),
          },
        };
      });
      await commitPage(db, spaceId, [key], changes, deps.write, record);
    });
    cursor = rows.length === ENRICHMENT_BATCH_SIZE ? rows.at(-1)?.id : undefined;
  } while (cursor);
}
