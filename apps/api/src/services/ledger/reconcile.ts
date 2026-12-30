import { type AccountRow, lockAccount } from "@sumdoor/db/queries/accounts";
import type { Db } from "@sumdoor/db/queries/db";
import {
  reconciliationBy,
  saveReconciliation,
  statementSnapshot,
} from "@sumdoor/db/queries/reconciliations";
import { RECONCILIATION_REASONS, RECONCILIATION_STATUSES } from "@sumdoor/db/vocabularies";
import { rollAccount } from "@sumdoor/ledger/balances";
import { z } from "zod";

import { today } from "../../api/today";
import { timeZone } from "../access/read-contracts";
import { hasStatement } from "../inbox/read-contracts";
import { creationDigest } from "../notifications/events";
import { LEDGER_DATE, NO_CURRENCY, type Refused, refused } from "./accounts";

const id = z.guid().toLowerCase();
export const START = z.strictObject({
  accountId: id,
  statementDate: LEDGER_DATE,
  currency: z
    .string()
    .regex(/^[A-Z]{3}$/)
    .refine((code) => code !== NO_CURRENCY),
  statementBalanceMinor: z.int(),
  inboxItemId: id.optional(),
  requestId: id.optional(),
});
const outcome = z.enum(RECONCILIATION_STATUSES);
const common = z.object({
  id,
  accountId: id,
  statementDate: LEDGER_DATE,
  currency: z.string(),
  statementBalanceMinor: z.int(),
  inboxItemId: id.nullable(),
  completeFrom: z.iso.date().nullable(),
});
export const RECONCILIATION = z.discriminatedUnion("status", [
  common.extend({
    status: outcome.exclude(["not_available"]),
    reason: z.null(),
    ledgerBalanceMinor: z.int(),
    differenceMinor: z.int(),
  }),
  common.extend({
    status: outcome.extract(["not_available"]),
    reason: z.enum(RECONCILIATION_REASONS),
    ledgerBalanceMinor: z.null(),
    differenceMinor: z.null(),
  }),
]);
type Input = z.output<typeof START>;
type Result = z.output<typeof RECONCILIATION>;
type Comparison = {
  [S in Result["status"]]: Omit<Result & { status: S }, keyof z.output<typeof common>>;
}[Result["status"]];

function unavailable(reason: (typeof RECONCILIATION_REASONS)[number]): Comparison {
  return { status: "not_available", reason, ledgerBalanceMinor: null, differenceMinor: null };
}

export function compareStatement(
  account: AccountRow,
  { statementDate, statementBalanceMinor }: Input,
  { anchors, reported, rows }: Awaited<ReturnType<typeof statementSnapshot>>,
  end: string,
): { comparison: Comparison; covered: string[] } {
  const { historyCompleteFrom, classification, currentMinor } = account;
  if (historyCompleteFrom && statementDate < historyCompleteFrom)
    return { comparison: unavailable("history_shallow"), covered: [] };
  const flows = rows.flatMap(({ date, amountMinor, status }) =>
    amountMinor !== null && status === "posted" ? [{ date, amountMinor }] : [],
  );
  const { days } = rollAccount(
    {
      classification,
      currentMinor,
      historyCompleteFrom,
      connectionFed: account.connectionId !== null,
      valuations: anchors,
      reported,
      flows,
    },
    end,
  );
  const day = days.find(({ date }) => date === statementDate);
  const ledgerBalanceMinor =
    reported.find(({ date }) => date === statementDate)?.amountMinor ?? day?.balanceMinor;
  if (ledgerBalanceMinor === undefined)
    return { comparison: unavailable("no_balance"), covered: [] };
  const first =
    historyCompleteFrom ??
    [days[0]?.date, reported[0]?.date, statementDate].sort()[0] ??
    statementDate;
  const through =
    day?.source === "reverse_derived"
      ? [...anchors, ...reported].reduce(
          (earliest, { date }) => (date > statementDate && date < earliest ? date : earliest),
          end,
        )
      : statementDate;
  if (
    rows.some(
      (r) =>
        r.date >= first && r.date <= through && (r.status !== "posted" || r.amountMinor === null),
    )
  )
    return { comparison: unavailable("needs_review"), covered: [] };
  const differenceMinor = statementBalanceMinor - ledgerBalanceMinor;
  return {
    comparison: {
      status: differenceMinor === 0 ? "agreed" : "mismatch",
      ledgerBalanceMinor,
      differenceMinor,
      reason: null,
    },
    covered: rows.filter((r) => r.date >= first && r.date <= statementDate).map((r) => r.id),
  };
}

export async function startReconciliation(
  db: Db,
  spaceId: string,
  input: Input,
): Promise<Refused | { ok: true; result: Result; created: boolean }> {
  const { accountId, currency, statementDate, statementBalanceMinor, inboxItemId } = input;
  const account = await lockAccount(db, spaceId, accountId);
  if (!account) return refused({ code: "FORBIDDEN" });
  const requestKey = creationDigest(input);
  const prior = await reconciliationBy(db, spaceId, { requestKey });
  if (prior) return { ok: true, result: RECONCILIATION.parse(prior), created: false };
  if (inboxItemId && !(await hasStatement(db, spaceId, inboxItemId)))
    return refused({ code: "FORBIDDEN" });
  const end = today(await timeZone(db, spaceId));
  if (currency !== account.currency || statementDate > end)
    return refused({ code: "BAD_REQUEST", reason: "statement_date_or_currency" });
  const snapshot = await statementSnapshot(db, account, end);
  const { comparison, covered } = compareStatement(account, input, snapshot, end);
  if (comparison.differenceMinor !== null && !Number.isSafeInteger(comparison.differenceMinor))
    return refused({ code: "BAD_REQUEST", reason: "difference_out_of_range" });
  const row = await saveReconciliation(
    db,
    {
      spaceId,
      accountId,
      currency,
      statementDate,
      statementBalanceMinor,
      requestKey,
      inboxItemId: inboxItemId ?? null,
      completeFrom: account.historyCompleteFrom,
      ...comparison,
    },
    covered,
  );
  const stored = row ?? (await reconciliationBy(db, spaceId, { requestKey }));
  return { ok: true, result: RECONCILIATION.parse(stored), created: row !== undefined };
}

export async function reconciliationStatus(db: Db, spaceId: string, id: string) {
  const row = await reconciliationBy(db, spaceId, { id });
  return row ? RECONCILIATION.parse(row) : null;
}
