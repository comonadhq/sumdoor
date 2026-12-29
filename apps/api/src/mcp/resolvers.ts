import type { Database } from "@sumdoor/db";
import type { Scope } from "@sumdoor/permissions/scopes";
import { z } from "zod";

import { doorError } from "../api/errors";
import type { SpacePrincipal } from "../api/resolve-principal";
import { rlsContextStatement } from "../api/roles";
import { requireScope } from "../api/scope";
import { INBOX_TRANSACTION_SCOPE } from "../services/inbox/create-transaction";
import { readAccount, readAccounts } from "../services/ledger/accounts";

export type NamedRow = {
  readonly id: string;
  readonly name: string;
};

const UUID_VALUE = z.guid();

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

type AccountArgument = string | { readonly field: string; readonly requiredScope: Scope };

export function accountArgumentMap(
  entries: readonly (readonly [string, AccountArgument])[] = [],
): ReadonlyMap<string, AccountArgument> {
  const result = new Map<string, AccountArgument>();
  for (const [tool, argument] of entries) {
    if (result.has(tool)) throw new Error(`Duplicate MCP Account argument for ${tool}`);
    result.set(tool, argument);
  }
  return result;
}

/* ═══ Spine (stack lane ops) — Access · Platform; B01–B06, B34 and spine PRs (ADR 0011 D5) ═══ */
const SPINE_ACCOUNT_ARGUMENTS = accountArgumentMap();

/* ═══ Lane A — ledger & rhythm (ADR 0011 D5) ══════════════════════════════════════════════════ */
const LANE_A_ACCOUNT_ARGUMENTS = accountArgumentMap([
  ["accounts_get", "id"],
  ["accounts_update", "id"],
  ["accounts_valuations", "id"],
  ["accounts_set_valuation", "id"],
  ["accounts_history", "id"],
]);

/* ═══ Lane B — connections & budgets (ADR 0011 D5) ════════════════════════════════════════════ */
const LANE_B_ACCOUNT_ARGUMENTS = accountArgumentMap();

/* ═══ Lane C — FX, merchants, inbox & agentic (ADR 0011 D5) ═══════════════════════════════════ */
const LANE_C_ACCOUNT_ARGUMENTS = accountArgumentMap([
  ["inbox_create_transaction", { field: "accountId", requiredScope: INBOX_TRANSACTION_SCOPE }],
]);

export function composeAccountArgumentMaps({
  spine = SPINE_ACCOUNT_ARGUMENTS,
  laneA = LANE_A_ACCOUNT_ARGUMENTS,
  laneB = LANE_B_ACCOUNT_ARGUMENTS,
  laneC = LANE_C_ACCOUNT_ARGUMENTS,
} = {}): ReadonlyMap<string, AccountArgument> {
  return accountArgumentMap([...spine, ...laneA, ...laneB, ...laneC]);
}

const ACCOUNT_ARGUMENT_OF_TOOL = composeAccountArgumentMaps();

interface AccountReader {
  readonly byId: (id: string) => Promise<Pick<NamedRow, "id"> | null>;
  readonly list: () => Promise<readonly NamedRow[]>;
}

type AccountCall = {
  readonly principal: SpacePrincipal;
  readonly tool: string;
} & (
  | { readonly database: Database; readonly accounts?: never }
  | { readonly accounts: AccountReader; readonly database?: never }
);

function withAccountReader(
  call: AccountCall,
  read: (accounts: AccountReader) => Promise<string>,
): Promise<string> {
  if (call.database === undefined) return read(call.accounts);
  const { principal } = call;
  return call.database.transaction(
    async (tx) => {
      await tx.execute(rlsContextStatement(principal));
      return read({
        byId: (id) => readAccount(tx, principal.spaceId, id),
        list: async () => (await readAccounts(tx, principal.spaceId)).data,
      });
    },
    { accessMode: "read only" },
  );
}

async function resolveAccount(call: AccountCall, value: string): Promise<string> {
  const trimmed = value.trim();
  const isId = UUID_VALUE.safeParse(trimmed).success;
  if (!isId) requireScope(call.principal, "accounts.read");
  return withAccountReader(call, async (reader) => {
    if (isId) {
      const account = await reader.byId(trimmed);
      if (account === null) throw doorError({ code: "FORBIDDEN" });
      return account.id;
    }
    const accounts = await reader.list();
    const needle = trimmed.toLowerCase();
    const matches = accounts.filter(({ name }) => name.trim().toLowerCase() === needle);
    if (matches.length > 1) {
      const listed = matches.map(({ id, name }) => `${name} (${id})`).join(", ");
      throw doorError({
        code: "BAD_REQUEST",
        reason: `Multiple Accounts match "${trimmed}". Send one of these ids: ${listed}`,
      });
    }
    return resolveNameOrId(value, accounts, "Account");
  });
}

export async function withResolvedAccount(
  call: AccountCall,
  args: Readonly<Record<string, unknown>>,
  argumentByTool = ACCOUNT_ARGUMENT_OF_TOOL,
): Promise<Readonly<Record<string, unknown>>> {
  const mapping = argumentByTool.get(call.tool);
  if (mapping === undefined) return args;
  if (typeof mapping !== "string") requireScope(call.principal, mapping.requiredScope);
  const argument = typeof mapping === "string" ? mapping : mapping.field;
  const value = args[argument];
  if (typeof value !== "string") return args;
  return { ...args, [argument]: await resolveAccount(call, value) };
}
