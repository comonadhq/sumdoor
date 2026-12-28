import type { Db } from "@sumdoor/db/queries/db";
import { merchantAliases, spaceMerchantOverrides } from "@sumdoor/db/schema";
import { NORMALIZED_CONFIDENCE, USER_CONFIDENCE, validMerchantText } from "@sumdoor/merchants";
import { and, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";

import { doorError } from "../../api/errors";
import { homeCountry } from "../access/read-contracts";
import type { DomainEvent } from "../emission";
import {
  type AssignRows,
  correctionCandidates,
  correctionSource,
  ENRICHMENT_BATCH_SIZE,
  type EnrichmentRow,
  MERCHANT_COLUMNS,
} from "../ledger/read-contracts";
import { approvedMerchantsByIds, approvedSearch } from "../platform/read-contracts";
import { descriptor, lockMerchantChanges } from "./aliases";
import { categoryChoices, proposals } from "./enrich";
import { merchantNames, merchantViews } from "./read-contracts";

export const SEARCH = z.strictObject({
  query: z.string().trim().max(128).refine(validMerchantText).default(""),
});
export const GET = z.strictObject({ id: z.guid() });

export async function searchMerchants(db: Db, spaceId: string, query: string) {
  const overrides = await db
    .select({ id: spaceMerchantOverrides.merchantId })
    .from(spaceMerchantOverrides)
    .where(
      and(
        eq(spaceMerchantOverrides.spaceId, spaceId),
        sql`strpos(lower(${spaceMerchantOverrides.displayName}),lower(${query})) > 0`,
      ),
    )
    .limit(50);
  const ids = await approvedSearch(
    db,
    query,
    overrides.map((o) => o.id),
  );
  const views = await merchantViews(db, spaceId, ids);
  return ids.flatMap((id) => views.get(id) ?? []);
}
export async function getMerchant(db: Db, spaceId: string, id: string) {
  const view = (await merchantViews(db, spaceId, [id])).get(id);
  if (!view) throw doorError({ code: "NOT_FOUND" });
  return view;
}

export const ASSIGN = z.strictObject({
  transactionId: z.guid(),
  merchantId: z.guid(),
  applyToSimilar: z.boolean().default(false),
});
export const ASSIGNED = z.object({ transactionId: z.guid(), merchantId: z.guid(), count: z.int() });
async function remember(
  db: Db,
  spaceId: string,
  source: EnrichmentRow,
  merchantId: string,
  country: string | null,
) {
  const pattern = descriptor(source);
  if (!pattern) return null;
  const provider = source.importBatchId ? "csv" : "manual";
  const [previous] = await db
    .select()
    .from(merchantAliases)
    .where(
      and(
        eq(merchantAliases.spaceId, spaceId),
        eq(merchantAliases.pattern, pattern),
        eq(merchantAliases.kind, "normalized"),
        eq(merchantAliases.provider, provider),
        country ? eq(merchantAliases.country, country) : isNull(merchantAliases.country),
      ),
    )
    .for("update");
  const id = previous?.id ?? crypto.randomUUID();
  if (previous)
    await db
      .update(merchantAliases)
      .set({ merchantId })
      .where(and(eq(merchantAliases.id, id), eq(merchantAliases.spaceId, spaceId)));
  else
    await db.insert(merchantAliases).values({
      id,
      merchantId,
      kind: "normalized",
      pattern,
      weight: 100,
      spaceId,
      provider,
      country,
      scope: "space",
    });
  return { id, before: previous?.merchantId ?? null, after: merchantId, pattern };
}

function market(row: EnrichmentRow, home: string | null) {
  return row.countrySource === "provider_location" ? (row.countryCode ?? home) : home;
}
async function matchingRows(
  db: Db,
  spaceId: string,
  source: EnrichmentRow,
  home: string | null,
  pattern: string,
) {
  const similar: EnrichmentRow[] = [];
  let cursor: string | undefined;
  do {
    const page = await correctionCandidates(db, spaceId, !!source.importBatchId, cursor);
    for (const row of page) {
      if (
        row.id !== source.id &&
        !MERCHANT_COLUMNS.some((key) => row.lockedFields.includes(key)) &&
        market(row, home) === market(source, home) &&
        descriptor(row) === pattern
      )
        similar.push(row);
    }
    cursor = page.length === ENRICHMENT_BATCH_SIZE ? page.at(-1)?.id : undefined;
  } while (cursor);
  return similar;
}

export async function assignMerchant(
  db: Db,
  spaceId: string,
  { transactionId, merchantId, applyToSimilar }: z.output<typeof ASSIGN>,
  write: AssignRows,
) {
  await lockMerchantChanges(db, spaceId);
  const [source] = await correctionSource(db, spaceId, transactionId);
  if (!source) throw doorError({ code: "FORBIDDEN" });
  const [merchant] = await approvedMerchantsByIds(db, [merchantId]);
  if (!merchant) throw doorError({ code: "NOT_FOUND" });
  const home = await homeCountry(db, spaceId);
  const alias = await remember(db, spaceId, source, merchantId, market(source, home));
  const similar =
    applyToSimilar && alias ? await matchingRows(db, spaceId, source, home, alias.pattern) : [];
  const displayName =
    (await merchantNames(db, spaceId, [merchantId])).get(merchantId) ?? merchant.canonicalName;
  const countryCode = merchant.countryCodes.length === 1 ? merchant.countryCodes[0] : undefined;
  const saved = await write(db, spaceId, source, merchantId, similar, async (targets) => {
    const selected = await categoryChoices(
      db,
      spaceId,
      targets,
      home,
      new Map(targets.map((r) => [r.id, merchant.defaultCategoryId])),
    );
    return proposals(
      db,
      spaceId,
      targets.map((expected) => {
        const categoryId = selected.get(expected.id);
        const explicit = expected.id === transactionId;
        return {
          expected,
          patch: {
            displayName,
            ...(explicit
              ? {}
              : {
                  merchantId,
                  merchantSource: "normalized",
                  merchantConfidence: NORMALIZED_CONFIDENCE,
                }),
            ...(categoryId ? { categoryId } : {}),
            ...(countryCode && expected.countrySource !== "provider_location"
              ? {
                  countryCode,
                  countrySource: "merchant",
                  countryConfidence: explicit ? USER_CONFIDENCE : NORMALIZED_CONFIDENCE,
                }
              : {}),
          },
        };
      }),
    );
  });
  if (!saved.ok) throw doorError(saved.refusal);
  const { rows } = saved;
  const result = { merchantId, transactionId, count: rows.length };
  const event: DomainEvent = {
    event: "merchant.assigned",
    keyParts: [transactionId, merchantId],
    payload: {
      ...result,
      applyToSimilar,
      alias: alias ? { kind: "normalized", pattern: alias.pattern, scope: "space" } : null,
    },
    undo: { rows, alias },
  };
  return { result, event };
}
