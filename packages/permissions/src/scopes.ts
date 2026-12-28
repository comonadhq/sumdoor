// Source: B05 Contracts › Scopes + Portal-only; ADR 0006 D5. Append-only.
export const SCOPES = [
  "profile.read",
  "profile.write",
  "accounts.read",
  "accounts.write",
  "connections.read",
  "connections.write",
  "transactions.read",
  "transactions.write",
  "transfers.read",
  "transfers.write",
  "merchants.read",
  "merchants.write",
  "categories.read",
  "categories.write",
  "rules.read",
  "rules.write",
  "recurring.read",
  "recurring.write",
  "budgets.read",
  "budgets.write",
  "debts.read",
  "debts.write",
  "investments.read",
  "investments.write",
  "trips.read",
  "trips.write",
  "inbox.read",
  "inbox.write",
  "documents.read",
  "documents.write",
  "reports.read",
  "reports.write",
  "insights.read",
  "insights.write",
  "webhooks.read",
  "webhooks.write",
  "merchants.admin",
  "notifications.read",
  "notifications.write",
] as const;

export type Scope = (typeof SCOPES)[number];

export const SCOPE_ALIASES = ["read", "all"] as const;

export type ScopeAlias = (typeof SCOPE_ALIASES)[number];

const READ_AND_ALL = { read: true, all: true } as const;
const ALL_ONLY = { read: false, all: true } as const;
const NEITHER = { read: false, all: false } as const;

const ALIAS_MEMBERSHIP = {
  "profile.read": READ_AND_ALL,
  "profile.write": ALL_ONLY,
  "accounts.read": READ_AND_ALL,
  "accounts.write": ALL_ONLY,
  "connections.read": READ_AND_ALL,
  "connections.write": ALL_ONLY,
  "transactions.read": READ_AND_ALL,
  "transactions.write": ALL_ONLY,
  "transfers.read": READ_AND_ALL,
  "transfers.write": ALL_ONLY,
  "merchants.read": READ_AND_ALL,
  "merchants.write": ALL_ONLY,
  "categories.read": READ_AND_ALL,
  "categories.write": ALL_ONLY,
  "rules.read": READ_AND_ALL,
  "rules.write": ALL_ONLY,
  "recurring.read": READ_AND_ALL,
  "recurring.write": ALL_ONLY,
  "budgets.read": READ_AND_ALL,
  "budgets.write": ALL_ONLY,
  "debts.read": READ_AND_ALL,
  "debts.write": ALL_ONLY,
  "investments.read": READ_AND_ALL,
  "investments.write": ALL_ONLY,
  "trips.read": READ_AND_ALL,
  "trips.write": ALL_ONLY,
  "inbox.read": READ_AND_ALL,
  "inbox.write": ALL_ONLY,
  "documents.read": READ_AND_ALL,
  "documents.write": ALL_ONLY,
  "reports.read": READ_AND_ALL,
  "reports.write": ALL_ONLY,
  "insights.read": READ_AND_ALL,
  "insights.write": ALL_ONLY,
  "webhooks.read": READ_AND_ALL,
  "webhooks.write": ALL_ONLY,
  "merchants.admin": NEITHER,
  "notifications.read": READ_AND_ALL,
  "notifications.write": ALL_ONLY,
} as const satisfies Record<Scope, Record<ScopeAlias, boolean>>;

export const NON_GRANTABLE_ADMIN_SCOPES: ReadonlySet<string> = new Set([
  "merchants.admin",
  "markets.admin",
]);

export const GRANTABLE_GRANULAR_SCOPES: readonly Scope[] = SCOPES.filter(
  (scope) => !NON_GRANTABLE_ADMIN_SCOPES.has(scope),
);

export function expandScopes(grant: readonly (Scope | ScopeAlias)[]): Scope[] {
  const named: ReadonlySet<Scope | ScopeAlias> = new Set(grant);
  return SCOPES.filter(
    (scope) =>
      named.has(scope) ||
      SCOPE_ALIASES.some((alias) => named.has(alias) && ALIAS_MEMBERSHIP[scope][alias]),
  );
}
