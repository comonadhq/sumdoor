import { cleanText, matchingKey, monogram, normaliseDescriptor } from "./normalise";
import { matchesGlobalPattern } from "./regex";

// Source: DS-362
export const USER_CONFIDENCE = 100;
export const NORMALIZED_CONFIDENCE = 90;

export const ALIAS_TIERS = [
  ["provider_entity", 100],
  ["exact", 95],
  ["normalized", NORMALIZED_CONFIDENCE],
  ["regex", 85],
  ["prefix", 80],
] as const;
type AliasKind = (typeof ALIAS_TIERS)[number][0];
type Provider = "csv" | "manual" | "saltedge" | "plaid";
type AmountSign = "debit" | "credit";

export interface MerchantInput {
  readonly rawDescriptor: string | null;
  readonly spaceId: string;
  readonly provider: Provider;
  readonly amountSign: AmountSign;
  readonly counterpartyName?: string | null;
  readonly providerEntityId?: string | null;
  readonly countryCode?: string | null;
  readonly homeCountry?: string | null;
  readonly mcc?: string | null;
  readonly existingUserMerchantId?: string | null;
  readonly locked?: boolean;
}

interface SignRestriction {
  readonly amountSign?: AmountSign | null;
}

export interface Merchant extends SignRestriction {
  readonly id: string;
  readonly status: "approved" | "pending" | "rejected" | "retired";
  readonly mergedInto?: string | null;
  readonly countryCodes: readonly string[];
  readonly mcc: readonly string[];
}

export interface MerchantAlias extends SignRestriction {
  readonly id: string;
  readonly kind: AliasKind;
  readonly pattern: string;
  readonly weight: number;
  readonly merchantId: string;
  readonly scope: "global" | "space";
  readonly spaceId: string | null;
  readonly provider: Provider | null;
  readonly country: string | null;
  readonly status: "active" | "rejected";
}

export interface TrigramCandidate extends SignRestriction {
  readonly merchantId: string;
  readonly similarity: number;
}

export interface MerchantCandidates {
  readonly merchants: readonly Merchant[];
  readonly aliases: readonly MerchantAlias[];
  readonly trigramCandidates: readonly TrigramCandidate[];
}

type UnresolvedReason = "no_match" | "ambiguous" | "locked" | "filtered_out";

export type MerchantResolution =
  | ({
      readonly resolved: true;
      readonly merchantId: string;
      readonly confidence: number;
    } & (
      | { readonly source: AliasKind; readonly matchedAliasId: string }
      | { readonly source: "trigram" | "user"; readonly matchedAliasId: null }
    ))
  | {
      readonly resolved: false;
      readonly merchantId: null;
      readonly matchedAliasId: null;
      readonly source: "descriptor";
      readonly confidence: null;
      readonly tidyDescriptor: string;
      readonly monogram: string;
      readonly reason: UnresolvedReason;
    };

function approved(merchant: Merchant): boolean {
  return merchant.status === "approved" && merchant.mergedInto == null;
}

function acceptsSign(
  candidate: SignRestriction,
  input: Pick<MerchantInput, "amountSign">,
): boolean {
  return candidate.amountSign == null || candidate.amountSign === input.amountSign;
}

function countryCode(value: string | null | undefined) {
  return value?.trim().toUpperCase() || null;
}

function filtersFor(input: MerchantInput) {
  return {
    country: countryCode(input.countryCode) ?? countryCode(input.homeCountry),
    mcc: input.mcc?.trim() || null,
    amountSign: input.amountSign,
    provider: input.provider,
    spaceId: input.spaceId,
  };
}

type Filters = ReturnType<typeof filtersFor>;

function eligibleMerchant(merchant: Merchant, input: Filters): boolean {
  return (
    approved(merchant) &&
    acceptsSign(merchant, input) &&
    (input.mcc === null ||
      merchant.mcc.length === 0 ||
      merchant.mcc.some((code) => code.trim() === input.mcc))
  );
}

function matchesCountry(merchant: Merchant, country: string | null): boolean {
  return (
    country === null ||
    merchant.countryCodes.length === 0 ||
    merchant.countryCodes.some((code) => countryCode(code) === country)
  );
}

function eligibleAlias(alias: MerchantAlias, input: Filters): boolean {
  if (alias.status !== "active" || !Number.isFinite(alias.weight) || !acceptsSign(alias, input))
    return false;
  const country = countryCode(alias.country);
  if (country !== null && country !== input.country) return false;
  if (alias.provider != null && alias.provider !== input.provider) return false;
  if (alias.scope === "global") return alias.spaceId === null;
  return (
    alias.scope === "space" &&
    alias.spaceId !== null &&
    input.spaceId.trim() !== "" &&
    alias.spaceId === input.spaceId &&
    alias.provider != null &&
    alias.kind !== "regex"
  );
}

function evidenceFor(text: string) {
  const { normalized, tidyDescriptor } = normaliseDescriptor(text);
  return { exact: cleanText(text), normalized, tidyDescriptor };
}

function matches(
  alias: MerchantAlias,
  input: MerchantInput,
  names: readonly ReturnType<typeof evidenceFor>[],
): boolean {
  const { kind, pattern } = alias;
  if (!pattern.trim()) return false;
  switch (kind) {
    case "provider_entity":
      return input.providerEntityId === pattern;
    case "exact":
      return names.some((name) => name.exact === cleanText(pattern));
    case "regex":
      return names.some((name) => matchesGlobalPattern(pattern, name.exact));
    case "normalized":
    case "prefix": {
      const key = matchingKey(pattern);
      return (
        key !== "" &&
        names.some(
          (name) =>
            name.normalized === key || (kind === "prefix" && name.normalized.startsWith(`${key} `)),
        )
      );
    }
    default: {
      const unknown: never = kind;
      return unknown;
    }
  }
}

function compareAliases(a: MerchantAlias, b: MerchantAlias): number {
  if (a.scope !== b.scope) return a.scope === "space" ? -1 : 1;
  if (a.kind === "prefix") {
    const length = matchingKey(b.pattern).length - matchingKey(a.pattern).length;
    if (length !== 0) return length;
  }
  if (a.weight !== b.weight) return b.weight - a.weight;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

function rankTrigrams(
  input: MerchantInput,
  eligible: ReadonlySet<string>,
  candidates: readonly TrigramCandidate[],
) {
  const scores = new Map<string, number>();
  for (const candidate of candidates) {
    const { merchantId, similarity } = candidate;
    if (!eligible.has(merchantId) || !acceptsSign(candidate, input)) continue;
    if (similarity > (scores.get(merchantId) ?? 0) && similarity <= 1)
      scores.set(merchantId, similarity);
  }
  const [best, runnerUp] = [...scores].sort((a, b) => b[1] - a[1]);
  if (!best || best[1] < 0.6) return "no_match";
  if (runnerUp && best[1] - runnerUp[1] + Number.EPSILON < 0.05) return "ambiguous";
  return { merchantId: best[0], confidence: Math.round(best[1] * 100) };
}

export function resolveMerchant(
  input: MerchantInput,
  candidates: MerchantCandidates,
): MerchantResolution {
  const { merchants, aliases, trigramCandidates } = candidates;
  const assigned = input.existingUserMerchantId?.trim() || null;
  if (assigned != null && merchants.some((m) => m.id === assigned && approved(m))) {
    return {
      resolved: true,
      merchantId: assigned,
      source: "user",
      matchedAliasId: null,
      confidence: USER_CONFIDENCE,
    };
  }

  const descriptor = evidenceFor(input.rawDescriptor ?? "");
  const counterparty = input.counterpartyName ? evidenceFor(input.counterpartyName) : null;
  function unresolved(reason: UnresolvedReason): MerchantResolution {
    const tidyDescriptor = descriptor.tidyDescriptor || counterparty?.tidyDescriptor || "";
    return {
      resolved: false,
      merchantId: null,
      source: "descriptor",
      matchedAliasId: null,
      confidence: null,
      tidyDescriptor,
      monogram: monogram(tidyDescriptor),
      reason,
    };
  }

  if (input.locked) return unresolved("locked");
  if (assigned != null) return unresolved("filtered_out");

  const names = [descriptor];
  if (counterparty) names.push(counterparty);
  const filters = filtersFor(input);
  const spaceAliasTargets = new Set<string>();
  const globalCandidates = new Set<string>();
  for (const merchant of merchants) {
    if (!eligibleMerchant(merchant, filters)) continue;
    spaceAliasTargets.add(merchant.id);
    if (matchesCountry(merchant, filters.country)) globalCandidates.add(merchant.id);
  }
  const eligible = aliases.filter((alias) => {
    const ids = alias.scope === "space" ? spaceAliasTargets : globalCandidates;
    return ids.has(alias.merchantId) && eligibleAlias(alias, filters);
  });
  for (const [source, confidence] of ALIAS_TIERS) {
    const [best] = eligible
      .filter((alias) => alias.kind === source && matches(alias, input, names))
      .sort(compareAliases);
    if (best)
      return {
        resolved: true,
        merchantId: best.merchantId,
        source,
        matchedAliasId: best.id,
        confidence,
      };
  }
  const result = rankTrigrams(input, globalCandidates, trigramCandidates);
  if (typeof result === "string") return unresolved(result);
  return { resolved: true, ...result, source: "trigram", matchedAliasId: null };
}
