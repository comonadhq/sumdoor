// Source: ADR 0006 D8 & D9; B05 Contracts › CLI. Replaced by OpenAPI generator in B25.
export type CliCommandEntry = Readonly<{
  readonly operationId: string;
  readonly command: string;
  readonly method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
  readonly path: string;
  readonly scope: string;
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
  },
  {
    operationId: "profile.options",
    command: "profile options",
    method: "GET",
    path: "/profile/options",
    scope: "profile.read",
  },

  /* ═══ Lane A — ledger & rhythm (ADR 0006 D8) ════════════════════════════════════════════════ */

  /* ═══ Lane B — connections & budgets (ADR 0006 D8) ══════════════════════════════════════════ */

  /* ═══ Lane C — FX, merchants, inbox & agentic (ADR 0006 D8) ═════════════════════════════════ */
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
] as const satisfies readonly CliCommandEntry[];

export function renderCommandsSnapshot(
  commands: readonly CliCommandEntry[] = CLI_COMMANDS,
): string {
  const sorted = [...commands].sort((a, b) => a.operationId.localeCompare(b.operationId));
  return `${JSON.stringify(sorted, null, 2)}\n`;
}
