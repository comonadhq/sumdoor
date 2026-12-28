// Source: ADR 0006 D8 & D9; B05 Contracts › CLI. Replaced by OpenAPI generator in B25.
export type CliCommandEntry = Readonly<{
  readonly operationId: string;
  readonly command: string;
  readonly method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
  readonly path: string;
  readonly scope: string;
  readonly exactlyOneOf?: readonly [string, string];
  readonly confirm?: boolean | "conditional";
}>;

export const CLI_COMMANDS = [
  /* ═══ Spine (stack lane ops) — Access · Platform; B01–B06 (ADR 0006 D8) ═════════════════════ */
  {
    operationId: "profile.get",
    command: "profile get",
    method: "GET",
    path: "/profile",
    scope: "profile.read",
  },
  {
    operationId: "profile.update",
    command: "profile update",
    method: "PATCH",
    path: "/profile",
    scope: "profile.write",
    confirm: "conditional",
  },
  {
    operationId: "profile.options",
    command: "profile options",
    method: "GET",
    path: "/profile/options",
    scope: "profile.read",
  },

  /* ═══ Lane A — ledger & rhythm (ADR 0006 D8) ════════════════════════════════════════════════ */
  {
    operationId: "accounts.list",
    command: "accounts list",
    method: "GET",
    path: "/accounts",
    scope: "accounts.read",
  },
  {
    operationId: "accounts.kinds",
    command: "accounts kinds",
    method: "GET",
    path: "/accounts/kinds",
    scope: "accounts.read",
  },
  {
    operationId: "accounts.balances",
    command: "accounts balances",
    method: "GET",
    path: "/accounts/balances",
    scope: "accounts.read",
  },
  {
    operationId: "accounts.get",
    command: "accounts get",
    method: "GET",
    path: "/accounts/{id}",
    scope: "accounts.read",
  },
  {
    operationId: "accounts.createManual",
    command: "accounts create-manual",
    method: "POST",
    path: "/accounts",
    scope: "accounts.write",
  },
  {
    operationId: "accounts.update",
    command: "accounts update",
    method: "PATCH",
    path: "/accounts/{id}",
    scope: "accounts.write",
  },
  {
    operationId: "accounts.history",
    command: "accounts history",
    method: "GET",
    path: "/accounts/{id}/history",
    scope: "accounts.read",
  },
  {
    operationId: "accounts.valuations",
    command: "accounts valuations",
    method: "GET",
    path: "/accounts/{id}/valuations",
    scope: "accounts.read",
  },
  {
    operationId: "accounts.setValuation",
    command: "accounts set-valuation",
    method: "PUT",
    path: "/accounts/{id}/valuations/{date}",
    scope: "accounts.write",
  },
  {
    operationId: "wallets.list",
    command: "wallets list",
    method: "GET",
    path: "/wallets",
    scope: "accounts.read",
  },
  {
    operationId: "wallets.upsert",
    command: "wallets upsert",
    method: "POST",
    path: "/wallets",
    scope: "accounts.write",
  },
  {
    operationId: "reports.netWorth",
    command: "reports net-worth",
    method: "GET",
    path: "/reports/net-worth",
    scope: "reports.read",
  },
  {
    operationId: "transactions.list",
    command: "tx list",
    method: "GET",
    path: "/transactions",
    scope: "transactions.read",
  },
  {
    operationId: "transactions.search",
    command: "tx search",
    method: "GET",
    path: "/transactions/search",
    scope: "transactions.read",
  },
  {
    operationId: "transactions.get",
    command: "tx get",
    method: "GET",
    path: "/transactions/{id}",
    scope: "transactions.read",
  },
  {
    operationId: "transactions.update",
    command: "tx update",
    method: "PATCH",
    path: "/transactions/{id}",
    scope: "transactions.write",
  },
  {
    operationId: "transactions.updateBulk",
    command: "tx update-bulk",
    method: "PATCH",
    path: "/transactions/bulk",
    scope: "transactions.write",
  },
  {
    operationId: "transactions.exclude",
    command: "tx exclude",
    method: "POST",
    path: "/transactions/exclude",
    scope: "transactions.write",
  },
  {
    operationId: "transactions.delete",
    command: "tx delete",
    method: "POST",
    path: "/transactions/delete",
    scope: "transactions.write",
    confirm: true,
  },
  {
    operationId: "transactions.split",
    command: "tx split",
    method: "POST",
    path: "/transactions/{id}/split",
    scope: "transactions.write",
  },
  {
    operationId: "transactions.attach",
    command: "tx attach",
    method: "POST",
    path: "/transactions/{id}/attach",
    scope: "transactions.write",
    exactlyOneOf: ["file", "uploadPath"],
  },
  {
    operationId: "transactions.create",
    command: "tx create",
    method: "POST",
    path: "/transactions",
    scope: "transactions.write",
  },
  {
    operationId: "transactions.detach",
    command: "tx detach",
    method: "POST",
    path: "/transactions/{id}/detach",
    scope: "transactions.write",
    confirm: true,
  },
  {
    operationId: "tags.list",
    command: "tags list",
    method: "GET",
    path: "/tags",
    scope: "transactions.read",
  },
  {
    operationId: "search.global",
    command: "search global",
    method: "GET",
    path: "/search/global",
    scope: "transactions.read",
  },
  {
    operationId: "activities.undo",
    command: "activities undo",
    method: "POST",
    path: "/activities/{id}/undo",
    scope: "notifications.write",
    confirm: true,
  },

  /* ═══ Lane B — connections & budgets (ADR 0006 D8) ══════════════════════════════════════════ */
  {
    operationId: "categories.list",
    command: "categories list",
    method: "GET",
    path: "/categories",
    scope: "categories.read",
  },
  {
    operationId: "categories.create",
    command: "categories create",
    method: "POST",
    path: "/categories",
    scope: "categories.write",
  },
  {
    operationId: "categories.update",
    command: "categories update",
    method: "PATCH",
    path: "/categories/{id}",
    scope: "categories.write",
  },
  {
    operationId: "categories.delete",
    command: "categories delete",
    method: "DELETE",
    path: "/categories/{id}",
    scope: "categories.write",
    confirm: true,
  },

  {
    operationId: "imports.list",
    command: "import list",
    method: "GET",
    path: "/imports",
    scope: "transactions.read",
  },
  {
    operationId: "imports.undo",
    command: "import undo",
    method: "POST",
    path: "/imports/{id}/undo",
    scope: "transactions.write",
    confirm: true,
  },
  {
    operationId: "imports.proposeMapping",
    command: "import propose-mapping",
    method: "POST",
    path: "/imports/mapping",
    scope: "transactions.read",
  },
  {
    operationId: "imports.create",
    command: "import create",
    method: "POST",
    path: "/imports",
    scope: "transactions.write",
  },
  {
    operationId: "imports.preview",
    command: "import preview",
    method: "GET",
    path: "/imports/{id}/preview",
    scope: "transactions.read",
  },
  {
    operationId: "imports.confirm",
    command: "import confirm",
    method: "POST",
    path: "/imports/{id}/confirm",
    scope: "transactions.write",
  },
  /* ═══ Lane C — FX, merchants, inbox & agentic (ADR 0006 D8) ═════════════════════════════════ */
  {
    operationId: "merchants.search",
    command: "merchants search",
    method: "GET",
    path: "/merchants",
    scope: "merchants.read",
  },
  {
    operationId: "merchants.get",
    command: "merchants get",
    method: "GET",
    path: "/merchants/{id}",
    scope: "merchants.read",
  },
  {
    operationId: "merchants.assign",
    command: "merchants assign",
    method: "POST",
    path: "/merchants/assign",
    scope: "merchants.write",
  },
  {
    operationId: "merchants.override",
    command: "merchants override",
    method: "POST",
    path: "/merchants/override",
    scope: "merchants.write",
  },
  {
    operationId: "merchants.submit",
    command: "merchants submit",
    method: "POST",
    path: "/merchants/submit",
    scope: "merchants.write",
  },
  {
    operationId: "fx.ratesGet",
    command: "fx rates-get",
    method: "GET",
    path: "/fx/rates",
    scope: "reports.read",
  },
  {
    operationId: "fx.ratesConvert",
    command: "fx rates-convert",
    method: "GET",
    path: "/fx/convert",
    scope: "reports.read",
  },
  {
    operationId: "export.transactions",
    command: "export transactions",
    method: "POST",
    path: "/transactions/export",
    scope: "transactions.write",
  },
  {
    operationId: "job.status",
    command: "job status",
    method: "GET",
    path: "/jobs/{id}",
    scope: "transactions.read",
  },
  {
    operationId: "onboarding.get",
    command: "onboarding get",
    method: "GET",
    path: "/onboarding",
    scope: "profile.read",
  },
] as const satisfies readonly CliCommandEntry[];

export function renderCommandsSnapshot(
  commands: readonly CliCommandEntry[] = CLI_COMMANDS,
): string {
  const sorted = [...commands].sort((a, b) => a.operationId.localeCompare(b.operationId));
  return `${JSON.stringify(sorted, null, 2)}\n`;
}
