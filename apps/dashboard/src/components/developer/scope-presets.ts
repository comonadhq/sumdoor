import { SCOPES, type Scope } from "@nech/permissions/scopes";

export type ScopePreset = "read" | "all" | "custom";
export type ExpiryPreset = "never" | "30d" | "90d" | "365d";
export type ApiKeyLifecycle = "active" | "revoked" | "expired";

const NON_GRANTABLE: ReadonlySet<string> = new Set([
  "merchants.admin",
  "markets.admin",
  "profile.delete",
  "billing.write",
]);

export const GRANTABLE_GRANULAR_SCOPES: readonly Scope[] = SCOPES.filter(
  (scope) => !NON_GRANTABLE.has(scope),
);

const DAY_MS = 24 * 60 * 60 * 1000;

export function scopesForSelection(
  preset: ScopePreset,
  customScopes: ReadonlySet<Scope>,
): string[] {
  switch (preset) {
    case "read":
      return ["read"];
    case "all":
      return ["all"];
    case "custom":
      return GRANTABLE_GRANULAR_SCOPES.filter((scope) => customScopes.has(scope));
    default: {
      const unknownPreset: never = preset;
      return unknownPreset;
    }
  }
}

export function expiryIsoFromPreset(
  preset: ExpiryPreset,
  nowMs: number = Date.now(),
): string | null {
  switch (preset) {
    case "never":
      return null;
    case "30d":
      return new Date(nowMs + 30 * DAY_MS).toISOString();
    case "90d":
      return new Date(nowMs + 90 * DAY_MS).toISOString();
    case "365d":
      return new Date(nowMs + 365 * DAY_MS).toISOString();
    default: {
      const unknownPreset: never = preset;
      return unknownPreset;
    }
  }
}

export function classifyApiKey(
  key: { readonly revokedAt: string | null; readonly expiresAt: string | null },
  nowMs: number = Date.now(),
): ApiKeyLifecycle {
  if (key.revokedAt !== null) return "revoked";
  if (key.expiresAt !== null && Date.parse(key.expiresAt) <= nowMs) return "expired";
  return "active";
}
