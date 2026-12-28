import type { TaskPayload } from "@sumdoor/jobs";
import { normaliseDescriptor } from "@sumdoor/merchants";

import { homeCountry } from "../../access/read-contracts";
import type { ExplicitJobContext } from "../../jobs/context";
import {
  ENRICHMENT_BATCH_SIZE,
  type EnrichmentRow,
  MERCHANT_COLUMNS,
  type MerchantProposal,
  merchantSpaces,
  type MerchantWriter,
  RESOLUTION_BATCH_SIZE,
  resolutionRows,
} from "../../ledger/read-contracts";
import { categoryChoices, commitPage, EnrichmentInputsChanged, resolve } from "../enrich";
import {
  CANDIDATE_PROCEDURE,
  candidateResult,
  DECISION_PROCEDURE,
  merchantNames,
  type ResolutionSource,
  resolutionSource,
} from "../read-contracts";

const MAX_PAGE_RETRIES = 2;

type Decision = Exclude<ResolutionSource, { kind: "skip" }>;
type Change = Pick<MerchantProposal, "expected" | "patch">;

function filter(source: Decision) {
  switch (source.kind) {
    case "approved":
      return {};
    case "updated":
    case "retired":
      return { merchantId: source.merchantId };
    case "rejected":
      return {
        displayName: source.proposedName,
        transactionId: source.transactionId,
      };
    default:
      return source satisfies never;
  }
}

async function changesFor(
  ctx: ExplicitJobContext,
  spaceId: string,
  source: Decision,
  rows: EnrichmentRow[],
  country: string | null,
) {
  const changes: Change[] = [];
  const defaults = new Map<string, string | null>();
  const followers: EnrichmentRow[] = [];
  const fallbacks = new Map<string, string | null>();
  const canonicalNames = new Map<string, string | null>();
  const targets: EnrichmentRow[] = [];
  for (const row of rows) {
    if (source.kind === "rejected" && row.lockedFields.includes("merchant_id")) {
      if (row.lockedFields.includes("display_name")) continue;
      const { merchantId, rawDescription } = row;
      if (merchantId && !canonicalNames.has(merchantId)) {
        ctx.signal.throwIfAborted();
        const current = resolutionSource.parse(
          await ctx.callApi(DECISION_PROCEDURE, { merchantId }),
        );
        canonicalNames.set(merchantId, current.kind === "updated" ? current.canonicalName : null);
      }
      const canonical = merchantId && canonicalNames.get(merchantId);
      fallbacks.set(
        row.id,
        canonical ?? (normaliseDescriptor(rawDescription ?? "").tidyDescriptor || null),
      );
      followers.push(row);
      continue;
    }
    if (
      (source.kind === "updated" || source.kind === "approved") &&
      row.merchantId === source.merchantId
    ) {
      if (!row.lockedFields.includes("display_name") && row.displayName !== source.canonicalName)
        followers.push(row);
      continue;
    }
    if (!MERCHANT_COLUMNS.some((key) => row.lockedFields.includes(key))) targets.push(row);
  }
  for (let i = 0; i < targets.length; i += ENRICHMENT_BATCH_SIZE) {
    ctx.signal.throwIfAborted();
    const slice = targets.slice(i, i + ENRICHMENT_BATCH_SIZE);
    const pool = candidateResult.parse(
      await ctx.callApi(CANDIDATE_PROCEDURE, {
        spaceId,
        transactionIds: slice.map((row) => row.id),
      }),
    );
    for (const expected of slice) {
      const match = resolve(expected, spaceId, country, pool);
      if (source.kind === "approved" && match.merchantId !== source.merchantId) continue;
      const merchant = pool.merchants.find((m) => m.id === match.merchantId);
      if (merchant) defaults.set(expected.id, merchant.defaultCategoryId);
      const countryCode =
        merchant?.countryCodes.length === 1 ? merchant.countryCodes[0] : undefined;
      const location =
        countryCode && expected.countrySource !== "provider_location"
          ? { countryCode, countrySource: "merchant" as const, countryConfidence: match.confidence }
          : expected.countrySource === "merchant"
            ? { countryCode: null, countrySource: null, countryConfidence: null }
            : {};
      changes.push({
        expected,
        patch: {
          merchantId: match.merchantId,
          merchantSource: match.source,
          merchantConfidence: match.confidence,
          displayName: match.resolved
            ? (merchant?.canonicalName ?? null)
            : match.tidyDescriptor || null,
          ...location,
        },
      });
    }
  }
  return { changes, defaults, followers, fallbacks };
}

export async function reResolve(
  payload: TaskPayload<"merchants.re_resolve">,
  ctx: ExplicitJobContext,
  write: MerchantWriter,
) {
  const source = resolutionSource.parse(await ctx.callApi(DECISION_PROCEDURE, payload));
  if (source.kind === "skip") return;
  const spaces =
    source.kind === "rejected"
      ? [source.spaceId]
      : await ctx.withTransaction((db) =>
          merchantSpaces(db, source.kind === "approved" ? undefined : source.merchantId),
        );
  for (const spaceId of spaces) {
    let cursor: string | undefined;
    let retries = 0;
    while (true) {
      ctx.signal.throwIfAborted();
      const afterId = cursor;
      const { rows, country } = await ctx.withTransaction(async (db) => ({
        rows: await resolutionRows(db, spaceId, filter(source), afterId),
        country: await homeCountry(db, spaceId),
      }));
      if (!rows.length) break;
      const { changes, defaults, followers, fallbacks } = await changesFor(
        ctx,
        spaceId,
        source,
        rows,
        country,
      );
      if (source.kind === "updated" || source.kind === "approved") {
        const latest = resolutionSource.parse(await ctx.callApi(DECISION_PROCEDURE, payload));
        if (latest.kind !== source.kind || latest.canonicalName !== source.canonicalName) return;
      }
      try {
        if (changes.length || followers.length)
          await ctx.withTransaction(async (db, record) => {
            const names = await merchantNames(db, spaceId, [
              ...new Set([
                ...changes.flatMap(({ patch }) => (patch.merchantId ? [patch.merchantId] : [])),
                ...followers.flatMap((row) => (row.merchantId ? [row.merchantId] : [])),
              ]),
            ]);
            const selected = await categoryChoices(
              db,
              spaceId,
              changes.map((c) => c.expected),
              country,
              defaults,
            );
            const patches: Change[] = changes.map(({ expected, patch }) => {
              const displayName = patch.merchantId && names.get(patch.merchantId);
              const categoryId = selected.get(expected.id);
              return {
                expected,
                patch: {
                  ...patch,
                  ...(displayName ? { displayName } : {}),
                  ...(categoryId ? { categoryId } : {}),
                },
              };
            });
            if (source.kind === "rejected") {
              for (const expected of followers) {
                const name = expected.merchantId ? names.get(expected.merchantId) : null;
                patches.push({
                  expected,
                  patch: { displayName: name ?? fallbacks.get(expected.id) ?? null },
                });
              }
            } else if (source.kind === "approved" || source.kind === "updated") {
              if (!names.get(source.merchantId))
                for (const expected of followers)
                  patches.push({ expected, patch: { displayName: source.canonicalName } });
            }
            if (!patches.length) return;
            const applied = await commitPage(
              db,
              spaceId,
              [payload.submissionId ?? payload.merchantId ?? ctx.correlationId, ctx.correlationId],
              patches,
              write,
              record,
            );
            if (
              (source.kind === "updated" || source.kind === "approved") &&
              applied < patches.length
            )
              throw new EnrichmentInputsChanged();
          });
      } catch (error) {
        if (!(error instanceof EnrichmentInputsChanged) || retries >= MAX_PAGE_RETRIES) throw error;
        retries++;
        continue;
      }
      retries = 0;
      if (rows.length < RESOLUTION_BATCH_SIZE) break;
      cursor = rows.at(-1)?.id;
    }
  }
}
