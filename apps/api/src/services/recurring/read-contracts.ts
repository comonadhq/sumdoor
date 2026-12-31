import { parseCadenceHint, type SeriesSignal } from "@sumdoor/categories";
import type { Db } from "@sumdoor/db/queries/db";
import {
  billOccurrences as bills,
  recurringRejections,
  recurringSeries as series,
} from "@sumdoor/db/schema";
import { minorUnitsFromDriver } from "@sumdoor/db/types";
import { calendarDay } from "@sumdoor/ledger/candidates";
import {
  isOpenBill,
  isSlotOccupied,
  openOccurrences,
  orderedBills,
  projectResolvedBills,
  reserveMargin,
  type ScheduleRow,
  slotMargin,
  targetBillOwner,
  targetKey,
} from "@sumdoor/recurring";
import {
  and,
  arrayOverlaps,
  eq,
  inArray,
  isNotNull,
  isNull,
  lte,
  notExists,
  notInArray,
  or,
  sql,
} from "drizzle-orm";
import { z } from "zod";

import { today } from "../../api/today";
import { type DetectionMode, recurringDetection, timeZone } from "../access/read-contracts";
import { getInboxItem, invoiceGroup } from "../inbox/read-contracts";
import {
  canonicalRecurringMembers,
  postedPaymentIdsThrough,
  projectionAccounts,
  projectionPayments,
  projectionRates,
} from "../ledger/read-contracts";

export async function invoiceFiles(db: Db, spaceId: string, inboxItemId: string) {
  const item = await getInboxItem(db, spaceId, inboxItemId);
  if (item?.type !== "invoice") return [];
  const group = z.object({ invoiceNumber: z.string().trim().min(1) }).safeParse(item.extracted);
  if (!group.success) return [item.id];
  return (await invoiceGroup(db, spaceId, group.data.invoiceNumber)).map((row) => row.inboxItemId);
}

export async function recurringMerchantSpaces(db: Db, merchantId: string) {
  const spaces = new Set<string>();
  for (const table of [series, recurringRejections]) {
    const rows = await db
      .selectDistinct({ spaceId: table.spaceId })
      .from(table)
      .where(eq(table.merchantId, merchantId));
    for (const { spaceId } of rows) spaces.add(spaceId);
  }
  return [...spaces];
}

export async function confirmedMemberships(db: Db, spaceId: string, ids: readonly string[]) {
  const result = new Map<string, SeriesSignal>();
  if (!ids.length) return result;
  const wanted = new Set(ids);
  const rows = await db
    .select({
      members: series.memberTransactionIds,
      importance: series.importance,
      flowTypeOverride: series.flowTypeOverride,
    })
    .from(series)
    .where(
      and(
        eq(series.spaceId, spaceId),
        eq(series.userConfirmed, true),
        arrayOverlaps(series.memberTransactionIds, [...wanted]),
      ),
    )
    .orderBy(series.id);
  for (const { members, importance, flowTypeOverride } of rows) {
    for (const id of members) {
      if (wanted.has(id) && !result.has(id))
        result.set(id, { importance, flowTypeOverride, userConfirmed: true });
    }
  }
  return result;
}

export async function confirmedMembership(db: Db, spaceId: string, transactionId: string) {
  return (await confirmedMemberships(db, spaceId, [transactionId])).get(transactionId) ?? null;
}

export const activeSeriesStatus = inArray(series.status, ["early_detection", "mature"]);

export function nonRejectedSeries(db: Db, spaceId: string) {
  return and(
    eq(series.spaceId, spaceId),
    notExists(
      db
        .select({ id: recurringRejections.id })
        .from(recurringRejections)
        .where(
          and(
            eq(recurringRejections.spaceId, spaceId),
            eq(recurringRejections.direction, series.direction),
            eq(recurringRejections.currency, series.currency),
            sql`${recurringRejections.targetAccountId} is not distinct from ${series.targetAccountId}`,
            or(
              sql`${recurringRejections.memberTransactionIds} && ${series.memberTransactionIds}`,
              sql`${recurringRejections.evidenceIds} && ${series.evidenceIds}`,
            ),
          ),
        ),
    ),
  );
}

export function eligibleSeries(db: Db, spaceId: string, mode: DetectionMode) {
  return and(
    nonRejectedSeries(db, spaceId),
    activeSeriesStatus,
    or(
      eq(series.userConfirmed, true),
      mode === "auto"
        ? and(
            eq(series.status, "mature"),
            sql`coalesce(array_length(${series.memberTransactionIds}, 1), 0) >= case when ${series.cadence} = 'annual' then 2 else 3 end`,
          )
        : undefined,
    ),
  );
}

export function targetBillAmount(
  bill: Pick<typeof bills.$inferSelect, "expectedMinor" | "overrideAmountMinor">,
) {
  const amount = bill.expectedMinor ?? bill.overrideAmountMinor;
  return amount === null ? null : BigInt(amount);
}

export async function targetBillFilter(
  db: Db,
  spaceId: string,
  targetIds: string[],
  mode: DetectionMode,
) {
  const groups = new Map<string, Parameters<typeof targetBillOwner>[0]>();
  if (targetIds.length) {
    const siblings = await db
      .select()
      .from(series)
      .where(
        and(
          eligibleSeries(db, spaceId, mode),
          eq(series.direction, "outflow"),
          inArray(series.targetAccountId, [...new Set(targetIds)]),
        ),
      );
    for (const row of siblings) {
      if (!row.targetAccountId) continue;
      const key = targetKey(row.targetAccountId, row.cadence, row.currency);
      const group = groups.get(key) ?? [];
      groups.set(key, [...group, calendarSeries(row)]);
    }
  }
  return (
    row: Pick<typeof series.$inferSelect, "id" | "targetAccountId" | "cadence" | "currency">,
    bill: Pick<
      typeof bills.$inferSelect,
      | "seriesId"
      | "transactionId"
      | "expectedMinor"
      | "overrideAmountMinor"
      | "currency"
      | "expectedDate"
    >,
    exactDate: () => boolean,
  ) => {
    if (bill.seriesId !== null) return bill.seriesId === row.id;
    if (!row.targetAccountId) return true;
    const group = groups.get(targetKey(row.targetAccountId, row.cadence, row.currency));
    if (!group || group.length < 2) return true;
    const owner = targetBillOwner(group, {
      transactionId: bill.transactionId,
      amountMinor: targetBillAmount(bill),
      currency: bill.currency,
      dueDate: bill.expectedDate,
    });
    return owner ? owner === row.id : exactDate();
  };
}

export function paymentIdentity({
  id,
  targetAccountId,
  cadence,
  currency,
}: Pick<
  typeof series.$inferSelect | typeof series,
  "id" | "targetAccountId" | "cadence" | "currency"
>) {
  return or(
    eq(bills.seriesId, id),
    targetAccountId
      ? and(
          inArray(bills.source, ["loan_payment", "card_due"]),
          eq(bills.targetAccountId, targetAccountId),
          eq(bills.cadence, cadence),
          eq(bills.currency, currency),
        )
      : undefined,
  );
}

const reminderFields = {
  id: series.id,
  targetAccountId: series.targetAccountId,
  cadence: series.cadence,
  matchRule: series.matchRule,
  nextExpected: series.nextExpected,
  importance: series.importance,
  expectedMinor: series.expectedMinor,
  currency: series.currency,
};

interface NextBill {
  series: Pick<typeof series.$inferSelect, keyof typeof reminderFields>;
  dayWindow: number;
  stored: Map<string, Pick<typeof bills.$inferSelect, "status" | "transactionId">>;
}

export async function nextBills(
  db: Db,
  spaceId: string,
  mode: DetectionMode,
  filter: { dueDate: string } | { seriesIds: string[] },
) {
  const slots = new Map<string, NextBill>();
  if ("seriesIds" in filter && !filter.seriesIds.length) return slots;
  const rows = await db
    .select({
      series: reminderFields,
      occurrence: {
        expectedDate: bills.expectedDate,
        seriesId: bills.seriesId,
        expectedMinor: bills.expectedMinor,
        overrideAmountMinor: bills.overrideAmountMinor,
        currency: bills.currency,
        status: bills.status,
        transactionId: bills.transactionId,
      },
    })
    .from(series)
    .leftJoin(bills, and(eq(bills.spaceId, series.spaceId), paymentIdentity(series)))
    .where(
      and(
        eligibleSeries(db, spaceId, mode),
        eq(series.direction, "outflow"),
        "dueDate" in filter
          ? eq(series.nextExpected, filter.dueDate)
          : inArray(series.id, filter.seriesIds),
      ),
    )
    .orderBy(series.id);
  const accepts = await targetBillFilter(
    db,
    spaceId,
    rows.flatMap(({ series: row, occurrence }) =>
      row.targetAccountId && occurrence?.seriesId === null ? [row.targetAccountId] : [],
    ),
    mode,
  );
  for (const { series: row, occurrence } of rows) {
    if (!row.nextExpected) continue;
    let slot = slots.get(row.id);
    if (!slot) {
      slot = {
        series: row,
        stored: new Map(),
        dayWindow: matchRule.parse(row.matchRule).day_window,
      };
      slots.set(row.id, slot);
    }
    if (
      occurrence &&
      accepts(row, occurrence, () => occurrence.expectedDate === row.nextExpected) &&
      isSlotOccupied(
        [calendarDay(occurrence.expectedDate)],
        calendarDay(row.nextExpected),
        row.cadence,
        slot.dayWindow,
      )
    )
      slot.stored.set(occurrence.expectedDate, occurrence);
  }
  return slots;
}

function outstanding(slot: NextBill | undefined, date: string) {
  if (!slot) return false;
  const { series, stored } = slot;
  if (date === series.nextExpected && stored.size === 0) return true;
  const bill = stored.get(date);
  return bill !== undefined && isOpenBill(bill);
}

export async function expectedBills(
  db: Db,
  spaceId: string,
  filter: { dueDate: string } | { occurrenceId: string },
) {
  const mode = await recurringDetection(db, spaceId);
  if (!mode) return [];
  const due = await db
    .select()
    .from(bills)
    .where(
      and(
        eq(bills.spaceId, spaceId),
        "dueDate" in filter
          ? eq(bills.expectedDate, filter.dueDate)
          : eq(bills.id, filter.occurrenceId),
        or(
          eq(bills.status, "expected"),
          "dueDate" in filter
            ? and(isNotNull(bills.seriesId), eq(bills.status, "overdue"))
            : undefined,
        ),
        isNull(bills.transactionId),
      ),
    )
    .orderBy(bills.id);
  const slots = await nextBills(db, spaceId, mode, {
    seriesIds: due.flatMap((bill) => (bill.seriesId ? [bill.seriesId] : [])),
  });
  return due
    .filter((bill) => !bill.seriesId || outstanding(slots.get(bill.seriesId), bill.expectedDate))
    .map((bill) => ({ ...bill, status: "expected" as const }));
}

export async function currentOccurrence(db: Db, spaceId: string, occurrenceId: string) {
  const [bill] = await expectedBills(db, spaceId, { occurrenceId });
  return bill ?? null;
}

export async function outstandingEssential(
  db: Db,
  spaceId: string,
  seriesId: string,
  expectedDate: string,
) {
  const mode = await recurringDetection(db, spaceId);
  if (!mode) return false;
  const slots = await nextBills(db, spaceId, mode, { seriesIds: [seriesId] });
  const slot = slots.get(seriesId);
  return slot?.series.importance === "essential" && outstanding(slot, expectedDate);
}

export async function reminderSpaces(db: Db, after?: string) {
  const rows = await db.execute(sql`
    select space_id from (
      select space_id from public.recurring_series
      union select space_id from public.bill_occurrences where status='expected'
    ) as candidates
    ${after ? sql`where space_id > ${after}` : sql``}
    order by space_id limit 500
  `);
  return rows.map((row) => z.guid().parse(row.space_id));
}

const projectionRange = z
  .object({ from: z.iso.date(), to: z.iso.date(), asOf: z.iso.date().optional() })
  .refine(({ from, to }) => from <= to);
const dayOfMonth = z.int().min(1).max(31);
const matchRule = z.object({ day_window: z.int().nonnegative() });
const rule = z.object({
  day: dayOfMonth.optional(),
  days: z
    .tuple([dayOfMonth, dayOfMonth])
    .refine(([first, second]) => first < second)
    .optional(),
  cadence_hint: z.unknown().optional(),
});

export function calendarSeries(row: typeof series.$inferSelect) {
  const { day, days, cadence_hint } = rule.parse(row.dayRule);
  const hint = cadence_hint == null ? null : parseCadenceHint(cadence_hint);
  if (hint && !hint.ok) throw new Error(hint.problem);
  return {
    ...row,
    expectedMinor: BigInt(row.expectedMinor),
    day: day ?? Number(row.nextExpected?.slice(-2) ?? 1),
    dayWindow: matchRule.parse(row.matchRule).day_window,
    days,
    cadenceHint: hint?.value,
  };
}

type Projection = ReturnType<typeof projectResolvedBills>;
const minor = (value: bigint | null) => (value === null ? null : minorUnitsFromDriver(value));
function projectedRow(row: Projection["rows"][number]) {
  return {
    ...row,
    amountMinor: minor(row.amountMinor),
    cashMinor: minor(row.cashMinor),
    committedMinor: minor(row.committedMinor),
    projectedBalanceMinor: minor(row.projectedBalanceMinor),
  };
}
function currencyTotal({ currency, amountMinor }: Projection["income"][number]) {
  return { currency, amountMinor: minorUnitsFromDriver(amountMinor) };
}

async function visibleLoanDecisions(
  db: Db,
  spaceId: string,
  active: ReturnType<typeof calendarSeries>[],
  stored: (typeof bills.$inferSelect)[],
) {
  const conflicts = stored.flatMap((bill) => {
    if (
      bill.source !== "loan_payment" ||
      bill.seriesId !== null ||
      bill.status !== "skipped" ||
      !bill.targetAccountId
    )
      return [];
    const matches = (row: ReturnType<typeof calendarSeries>) =>
      row.targetAccountId === bill.targetAccountId &&
      row.cadence === bill.cadence &&
      row.currency === bill.currency;
    const group = active.filter(matches);
    return group.some((row) => row.nextExpected === bill.expectedDate)
      ? [{ bill, target: bill.targetAccountId, group, matches }]
      : [];
  });
  if (!conflicts.length) return stored;
  const muted = await db
    .select()
    .from(series)
    .where(
      and(
        nonRejectedSeries(db, spaceId),
        eq(series.status, "muted"),
        eq(series.direction, "outflow"),
        inArray(
          series.targetAccountId,
          conflicts.map(({ target }) => target),
        ),
      ),
    );
  if (!muted.length) return stored;
  const peers = muted.map(calendarSeries);
  const hidden = new Set<string>();
  for (const { bill, group, matches } of conflicts) {
    const owner = targetBillOwner([...group, ...peers.filter(matches)], {
      transactionId: bill.transactionId,
      amountMinor: targetBillAmount(bill),
      currency: bill.currency,
      dueDate: bill.expectedDate,
    });
    if (peers.some((row) => row.id === owner)) hidden.add(bill.id);
  }
  return stored.filter((row) => !hidden.has(row.id));
}

export async function recurringProjection(
  db: Db,
  spaceId: string,
  range: z.input<typeof projectionRange>,
  schedule: readonly ScheduleRow[] = [],
) {
  const { from, to, asOf = today(await timeZone(db, spaceId)) } = projectionRange.parse(range);
  const mode = await recurringDetection(db, spaceId);
  const ownedSchedules = mode ? schedule.filter((s) => s.spaceId === spaceId) : [];
  const inRangeSchedules = ownedSchedules.filter((s) => s.dueDate <= to);
  const eligible = mode
    ? await db
        .select()
        .from(series)
        .where(eligibleSeries(db, spaceId, mode))
    : [];
  const active = eligible.map(calendarSeries);
  const seriesIds = active.map((s) => s.id);
  const earliest = [
    from,
    asOf,
    ...active.flatMap((s) => (s.nextExpected ? [s.nextExpected] : [])),
    ...inRangeSchedules.map((s) => s.dueDate),
  ].reduce((a, b) => (a < b ? a : b));
  let scheduleLookahead = 0;
  let slotLookahead = 0;
  for (const row of [...active, ...ownedSchedules]) {
    const dayWindow = "dayWindow" in row ? row.dayWindow : 0;
    const slot = slotMargin(row.cadence, dayWindow);
    const through = reserveMargin(row.cadence, dayWindow) + slot;
    scheduleLookahead = Math.max(scheduleLookahead, through);
    slotLookahead = Math.max(slotLookahead, through + slot);
  }
  const end = Temporal.PlainDate.from(to);
  const scheduleLookaheadTo = end.add({ days: scheduleLookahead }).toString();
  const slotLookaheadTo = end.add({ days: slotLookahead }).toString();
  const schedules = ownedSchedules.filter((s) => s.dueDate <= scheduleLookaheadTo);
  const saved = mode
    ? await db
        .select()
        .from(bills)
        .where(
          and(
            eq(bills.spaceId, spaceId),
            or(
              lte(bills.expectedDate, to),
              and(
                lte(bills.expectedDate, slotLookaheadTo),
                or(isNotNull(bills.seriesId), isNotNull(bills.targetAccountId)),
              ),
            ),
            or(
              inArray(bills.seriesId, seriesIds),
              inArray(
                bills.targetAccountId,
                [...active, ...schedules].flatMap((s) =>
                  s.targetAccountId ? [s.targetAccountId] : [],
                ),
              ),
              and(
                isNull(bills.seriesId),
                or(
                  sql`${bills.expectedDate} >= ${earliest}`,
                  inArray(bills.status, ["expected", "overdue", "missed"]),
                  and(
                    isNotNull(bills.transactionId),
                    inArray(bills.status, ["paid", "paid_different", "late"]),
                    notInArray(bills.transactionId, postedPaymentIdsThrough(db, spaceId, asOf)),
                  ),
                ),
              ),
            ),
          ),
        )
    : [];
  const stored = await visibleLoanDecisions(db, spaceId, active, saved);
  const inRange = stored.filter((b) => b.expectedDate <= to);
  const linked = await projectionPayments(
    db,
    spaceId,
    inRange.flatMap((b) => (b.transactionId ? [b.transactionId] : [])),
  );
  const byId = new Map(linked.map((payment) => [payment.id, payment]));
  const occurrences = stored.map((b) => {
    const payment = b.expectedDate <= to && b.transactionId ? byId.get(b.transactionId) : undefined;
    return {
      ...b,
      paymentDate: payment?.effectiveDate ?? null,
      ...(b.source === "invoice" &&
        payment?.effectiveDate &&
        payment.effectiveDate > asOf && { paymentAccountId: payment.accountId }),
      expectedMinor: b.expectedMinor === null ? null : BigInt(b.expectedMinor),
      overrideAmountMinor: b.overrideAmountMinor === null ? null : BigInt(b.overrideAmountMinor),
    };
  });
  const targets = new Set(
    schedules.map((s) => targetKey(s.targetAccountId, s.cadence, s.currency)),
  );
  const open = openOccurrences(inRange);
  const matching = active.filter(
    (s) =>
      s.direction === "outflow" &&
      ((s.targetAccountId && targets.has(targetKey(s.targetAccountId, s.cadence, s.currency))) ||
        open(s).length > 0),
  );
  const memberIds = [...new Set(matching.flatMap((s) => s.memberTransactionIds))];
  const members = await canonicalRecurringMembers(db, spaceId, memberIds);
  const canonicalIds = [...new Set(Array.from(members.values(), (member) => member.id))];
  const links = canonicalIds.length
    ? await db
        .select({ transactionId: bills.transactionId })
        .from(bills)
        .where(and(eq(bills.spaceId, spaceId), inArray(bills.transactionId, canonicalIds)))
    : [];
  const alreadyLinked = new Set(links.map((row) => row.transactionId));
  const memberPayments = matching.map((s) => ({
    seriesId: s.id,
    targetAccountId: s.targetAccountId,
    cadence: s.cadence,
    dayWindow: s.dayWindow,
    tolerancePct: s.expectedTolerancePct,
    payments: s.memberTransactionIds.flatMap((id) => {
      const member = members.get(id);
      return member &&
        !alreadyLinked.has(member.id) &&
        member.effectiveDate <= asOf &&
        member.amountMinor !== null &&
        member.amountMinor < 0n
        ? [{ ...member, amountMinor: member.amountMinor }]
        : [];
    }),
  }));
  const resolved = mode
    ? orderedBills({ memberPayments, spaceId, asOf, to, series: active, occurrences, schedules })
    : [];
  const activeBills = resolved.filter(
    (b) => b.dueDate >= from || (isOpenBill(b) && (b.direction === "outflow" || b.dueDate >= asOf)),
  );
  const payers = new Set([
    ...active.map((s) => s.primaryAccountId),
    ...activeBills.flatMap((b) => (b.payingAccountId ? [b.payingAccountId] : [])),
  ]);
  const accounts = mode ? await projectionAccounts(db, spaceId, asOf, payers) : [];
  const currencies = new Set(
    [...active, ...activeBills].flatMap((row) => (row.currency ? [row.currency] : [])),
  );
  const rates = mode ? await projectionRates(db, spaceId, asOf, currencies) : [];
  const missingRates = new Set(rates.filter((r) => !r.rate).map((r) => r.currency));
  const projection = projectResolvedBills(
    { asOf, from, accounts, missingRates, unavailable: !mode },
    resolved,
  );
  return {
    asOf,
    from,
    to,
    rates,
    accounts: accounts
      .filter((a) => payers.has(a.accountId))
      .map((a) => ({ ...a, balanceMinor: minor(a.balanceMinor) })),
    coverage: projection.coverage,
    rows: projection.rows.map(projectedRow),
    overdue: projection.overdue.map(projectedRow),
    committed: projection.committed.map(currencyTotal),
    income: projection.income.map(currencyTotal),
  };
}
