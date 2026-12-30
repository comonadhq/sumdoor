/// <reference lib="esnext.temporal" />
import { z } from "zod";

import type { NotificationDefinition } from "./registry";

const localTime = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/);
export const spendThresholdInput = z.strictObject({
  amountMinor: z.int().positive(),
  currency: z.string().regex(/^[A-Z]{3}$/),
});

export function hasSpendCurrency(threshold: z.infer<typeof spendThresholdInput>) {
  return threshold.currency !== "XXX";
}

export const notificationPreferences = z.strictObject({
  quiet_hours: z
    .union([
      z.literal(false),
      z
        .strictObject({ start: localTime, end: localTime })
        .refine(({ start, end }) => start !== end),
    ])
    .default({ start: "22:00", end: "07:00" }),
  digest: z
    .strictObject({ weekday: z.int().min(1).max(7), hour: z.int().min(0).max(23) })
    .optional(),
  email_detail: z.enum(["minimal", "full"]).default("minimal"),
  large_spend_threshold: spendThresholdInput.refine(hasSpendCurrency).optional(),
  email_paused: z
    .strictObject({
      reason: z.enum(["bounced", "complained", "suppressed"]),
      at: z.iso.datetime({ offset: true }),
    })
    .optional(),
});

type Preferences = z.infer<typeof notificationPreferences>;
const channels = ["email", "push"] as const;
type Channel = (typeof channels)[number];
type Override = { readonly channel: Channel; readonly enabled: boolean };

export function changeCell(row: NotificationDefinition, channel: Channel, enabled: boolean | null) {
  const value = row[channel];
  if (row.inAppOnly || row.class === "legal" || value === "locked_on" || value === "never")
    return { kind: "refused", code: "BAD_REQUEST", reason: "locked" } as const;
  if (enabled === null || enabled === (value === "on")) return { kind: "delete" } as const;
  return { kind: "set", enabled } as const;
}

export function channelEnabled(
  row: NotificationDefinition,
  channel: Channel,
  overrides: readonly Override[],
): boolean {
  const value = row[channel];
  if (row.inAppOnly) return false;
  if (row.class === "legal") return channel === "email";
  if (value === "locked_on" || value === "never") return value === "locked_on";
  return overrides.find((cell) => cell.channel === channel)?.enabled ?? value === "on";
}

const transactionNotices = new Set([
  "large_spend",
  "series_missed",
  "series_amount_changed",
  "series_account_changed",
  "bill_due",
  "invoice_due",
  "envelope_overspent",
  "duplicate_found",
  "transaction_needs_review",
  "receipt_match_suggested",
]);
export type NoticeSource = {
  readonly origin: "live" | "import" | "first_sync" | "relink" | "base_currency_recompute";
  readonly effectiveDate?: string;
  readonly rateMissing?: boolean;
};

function local(at: number, timeZone: string) {
  return Temporal.Instant.fromEpochMilliseconds(at).toZonedDateTimeISO(timeZone);
}

export function noticeKey(
  row: NotificationDefinition,
  key: string,
  payload: DeliveryContext["payload"],
  at: number,
  timeZone: string,
) {
  if (!row.inAppOnly || !row.combine) return key;
  return `${row.combine.key(payload)}:${local(at, timeZone).toPlainDate()}`;
}

export function isNews(
  type: string,
  source: NoticeSource | undefined,
  at: number,
  timeZone: string,
): boolean {
  if (!transactionNotices.has(type)) return true;
  if (source?.origin !== "live") return false;
  if (type !== "large_spend") return true;
  if (source.rateMissing || !source.effectiveDate) return false;
  const cutoff = local(at, timeZone).toPlainDate().subtract({ days: 3 });
  return Temporal.PlainDate.compare(source.effectiveDate, cutoff) >= 0;
}

export function quietUntil(
  at: number,
  timeZone: string,
  quiet: Preferences["quiet_hours"],
): number {
  if (!quiet) return at;
  const here = local(at, timeZone);
  const time = here.toPlainTime().toString({ smallestUnit: "minute", roundingMode: "trunc" });
  const overnight = quiet.start > quiet.end;
  if (overnight ? time < quiet.start && time >= quiet.end : time < quiet.start || time >= quiet.end)
    return at;
  const day = overnight && time >= quiet.start ? here.add({ days: 1 }) : here;
  const end = day.toPlainDate().toPlainDateTime(quiet.end);
  // A repeated release minute must not send the second occurrence back in time.
  const first = end.toZonedDateTime(timeZone).epochMilliseconds;
  return first >= at
    ? first
    : end.toZonedDateTime(timeZone, { disambiguation: "later" }).epochMilliseconds;
}

export type DeliveryContext = {
  readonly at: number;
  readonly timeZone: string;
  readonly actorKind: string;
  readonly door: string | null;
  readonly preferences: Preferences;
  readonly overrides: readonly Override[];
  readonly payload: Readonly<Record<string, unknown>>;
};

export type DeliveryPlan = {
  readonly channel: Channel;
  readonly combineKey: string | null;
  readonly scheduledFor: number;
  readonly detail: Preferences["email_detail"];
} & (
  | { readonly status: "pending"; readonly reason: null }
  | { readonly status: "held"; readonly reason: "quiet_hours" | "combine_wait" }
);

export function deliveryPlans(
  row: NotificationDefinition,
  context: DeliveryContext,
): DeliveryPlan[] {
  const { at, preferences, overrides, payload, timeZone } = context;
  const echo =
    context.actorKind === "user" &&
    context.door === "trpc" &&
    !row.asynchronous &&
    row.class === "service";
  const eligible = channels.filter(
    (channel) =>
      channelEnabled(row, channel, overrides) &&
      (channel !== "email" || (!echo && (!preferences.email_paused || row.class === "legal"))),
  );
  if (!eligible.length) return [];
  const combineKey = row.combine?.key(payload) ?? null;
  const ready = at + (row.combine?.wait ?? 0) * 60_000;
  const scheduledFor =
    row.class === "security" ? ready : quietUntil(ready, timeZone, preferences.quiet_hours);
  return eligible.map((channel) => {
    const plan = { channel, combineKey, scheduledFor, detail: preferences.email_detail };
    if (scheduledFor > ready) return { ...plan, status: "held", reason: "quiet_hours" };
    if (ready > at) return { ...plan, status: "held", reason: "combine_wait" };
    return { ...plan, status: "pending", reason: null };
  });
}

type Send = { readonly spaceId: string; readonly channel: Channel; readonly at: number };

export function atCapacity(
  row: NotificationDefinition,
  send: Send,
  previous: readonly Send[],
): boolean {
  if (row.priority === 1 || row.class !== "service") return false;
  const start = send.at - 24 * 60 * 60_000;
  return (
    previous.filter(
      (p) =>
        p.spaceId === send.spaceId && p.channel === send.channel && p.at > start && p.at <= send.at,
    ).length >= 10
  );
}
