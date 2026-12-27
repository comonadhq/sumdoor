import { z } from "zod";

import { doorError } from "../api/errors";

export type NamedRow = {
  readonly id: string;
  readonly name: string;
};

const UUID_VALUE = z.guid();

/* ═══ Spine (stack lane ops) — Access · Platform; B01–B06, B34 and spine PRs (ADR 0011 D5) ═══ */

// Source: B05 Contracts › MCP (name-or-id resolvers).
export function resolveNameOrId(
  value: string,
  rows: readonly NamedRow[],
  entityLabel: string,
): string {
  const trimmed = value.trim();
  if (UUID_VALUE.safeParse(trimmed).success) {
    const normalizedId = trimmed.toLowerCase();
    const byId = rows.find((row) => row.id.toLowerCase() === normalizedId);
    if (byId !== undefined) return byId.id;
    throw doorError({
      code: "BAD_REQUEST",
      reason: `${entityLabel} not found`,
    });
  }

  const needle = trimmed.toLowerCase();
  const matches = rows.filter((row) => row.name.trim().toLowerCase() === needle);
  if (matches.length === 1 && matches[0] !== undefined) {
    return matches[0].id;
  }

  const available = rows.map((row) => row.name).sort();
  const suffix =
    available.length === 0
      ? `No ${entityLabel} records exist in this Space.`
      : `Available: ${available.join(", ")}`;
  const prefix =
    matches.length > 1
      ? `Multiple ${entityLabel} records match "${trimmed}".`
      : `Unknown ${entityLabel} "${trimmed}".`;
  throw doorError({
    code: "BAD_REQUEST",
    reason: `${prefix} ${suffix}`,
  });
}

/* ═══ Lane A — ledger & rhythm (ADR 0011 D5) ══════════════════════════════════════════════════ */

import type { Database } from "@sumdoor/db";

import type { SpacePrincipal } from "../api/resolve-principal";
import { rlsContextStatement } from "../api/roles";
import { requireScope } from "../api/scope";
import { readAccount, readAccounts } from "../services/ledger/accounts";

const ACCOUNT_ARGUMENT_OF_TOOL: ReadonlyMap<string, string> = new Map([
  ["accounts_get", "id"],
  ["accounts_update", "id"],
  ["accounts_valuations", "id"],
  ["accounts_set_valuation", "id"],
  ["accounts_history", "id"],
]);

async function resolveAccount(
  database: Database,
  principal: SpacePrincipal,
  value: string,
): Promise<string> {
  const isId = UUID_VALUE.safeParse(value.trim()).success;
  if (!isId) requireScope(principal, "accounts.read");
  return database.transaction(
    async (tx) => {
      await tx.execute(rlsContextStatement(principal));
      if (isId) {
        const account = await readAccount(tx, principal.spaceId, value.trim());
        if (account === null) throw doorError({ code: "FORBIDDEN" });
        return account.id;
      }
      const { data: accounts } = await readAccounts(tx, principal.spaceId);
      const needle = value.trim().toLowerCase();
      const matches = accounts.filter(({ name }) => name.trim().toLowerCase() === needle);
      if (matches.length > 1) {
        const listed = matches.map(({ id, name }) => `${name} (${id})`).join(", ");
        throw doorError({
          code: "BAD_REQUEST",
          reason: `Multiple Accounts match "${value.trim()}". Send one of these ids: ${listed}`,
        });
      }
      return resolveNameOrId(value, accounts, "Account");
    },
    { accessMode: "read only" },
  );
}

export async function withResolvedAccount(
  call: { readonly database: Database; readonly principal: SpacePrincipal; readonly tool: string },
  args: Readonly<Record<string, unknown>>,
): Promise<Readonly<Record<string, unknown>>> {
  const argument = ACCOUNT_ARGUMENT_OF_TOOL.get(call.tool);
  if (argument === undefined) return args;
  const value = args[argument];
  if (typeof value !== "string") return args;
  return { ...args, [argument]: await resolveAccount(call.database, call.principal, value) };
}

/* ═══ Lane B — connections & budgets (ADR 0011 D5) ════════════════════════════════════════════ */

/* ═══ Lane C — FX, merchants, inbox & agentic (ADR 0011 D5) ═══════════════════════════════════ */
