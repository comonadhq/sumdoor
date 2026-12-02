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

/* ═══ Lane B — connections & budgets (ADR 0011 D5) ════════════════════════════════════════════ */

/* ═══ Lane C — FX, merchants, inbox & agentic (ADR 0011 D5) ═══════════════════════════════════ */
