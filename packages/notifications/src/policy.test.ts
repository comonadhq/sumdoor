import { expect, test } from "bun:test";

import {
  atCapacity,
  changeCell,
  channelEnabled,
  type DeliveryContext,
  deliveryPlans,
  isNews,
  noticeKey,
  notificationPreferences,
  quietUntil,
} from "./policy";
import { requireDefinition } from "./registry";

const service = requireDefinition("export_completed");
const security = requireDefinition("api_key_created");
const legal = { ...security, class: "legal", priority: 1 } as const;
const prefs = notificationPreferences.parse({});
const now = Date.parse("2026-10-24T21:00:00Z");
const hour = 3600000;
const context: DeliveryContext = {
  at: now,
  timeZone: "Europe/London",
  actorKind: "system",
  door: "job",
  preferences: prefs,
  overrides: [],
  payload: {},
};

test("sparse settings can change and reset only editable cells", () => {
  expect(changeCell(service, "email", false)).toEqual({ kind: "set", enabled: false });
  expect(changeCell(service, "email", null)).toEqual({ kind: "delete" });
  expect(changeCell(service, "email", true)).toEqual({ kind: "delete" });
  expect(channelEnabled(service, "email", [])).toBe(true);
  expect(channelEnabled(service, "email", [{ channel: "email", enabled: false }])).toBe(false);
  for (const [row, channel] of [
    [legal, "email"],
    [legal, "push"],
    [security, "email"],
    [requireDefinition("import_completed"), "email"],
  ] as const) {
    expect(changeCell(row, channel, null)).toEqual({
      kind: "refused",
      code: "BAD_REQUEST",
      reason: "locked",
    });
  }
  expect(channelEnabled(legal, "email", [{ channel: "email", enabled: false }])).toBe(true);
  expect(
    channelEnabled(requireDefinition("import_completed"), "push", [
      { channel: "push", enabled: true },
    ]),
  ).toBe(false);
});

test.each(["merchant_approved", "merchant_rejected"])(
  "%s stays in-app even when both channels have an enabled override",
  (type) => {
    const row = requireDefinition(type);
    expect(row.entityScope).toBe("merchants.read");
    expect(
      deliveryPlans(row, {
        ...context,
        actorKind: "platform",
        door: "trpc",
        overrides: [
          { channel: "email", enabled: true },
          { channel: "push", enabled: true },
        ],
      }),
    ).toEqual([]);
  },
);

test("settings keep currency and whole minor units and reject invalid times", () => {
  expect(prefs.email_detail).toBe("minimal");
  const settings = {
    quiet_hours: false,
    email_detail: "full",
    digest: { weekday: 7, hour: 0 },
    large_spend_threshold: { amountMinor: 501, currency: "INR" },
    email_paused: { reason: "bounced", at: "2026-10-01T00:00:00Z" },
  } as const;
  expect(notificationPreferences.parse(settings)).toEqual(settings);
  for (const invalid of [
    { digest: { weekday: 0, hour: 24 } },
    { quiet_hours: { start: "8:00", end: "29:00" } },
    { large_spend_threshold: { amountMinor: 1.1, currency: "USD" } },
    { large_spend_threshold: { amountMinor: 1, currency: "XXX" } },
    { large_spend_threshold: { amountMinor: 1 } },
    { email_paused: { reason: "other", at: "invalid" } },
  ])
    expect(notificationPreferences.safeParse(invalid).success).toBe(false);
  expect(
    deliveryPlans(service, { ...context, preferences: notificationPreferences.parse(settings) }),
  ).toEqual([]);
});

test("[control:B16B-TIME] release follows local 07:00 through both repeated hours and a fixed offset", () => {
  const nyStart = Date.parse("2026-10-31T22:00:00-04:00");
  for (const [zone, start, hours] of [
    ["Europe/London", now, 10],
    ["America/New_York", nyStart, 10],
    ["Asia/Kolkata", Date.parse("2026-10-24T22:00:00+05:30"), 9],
  ] as const) {
    const end = start + hours * hour;
    for (const t of [start, start + 3.5 * hour, start + 4.5 * hour, end - 1])
      expect(quietUntil(t, zone, prefs.quiet_hours)).toBe(end);
    expect(quietUntil(end, zone, prefs.quiet_hours)).toBe(end);
    expect(quietUntil(start - 1, zone, prefs.quiet_hours)).toBe(start - 1);
    expect(quietUntil(start, zone, false)).toBe(start);
  }
  expect(quietUntil(Date.parse("2026-03-28T22:00Z"), "Europe/London", prefs.quiet_hours)).toBe(
    Date.parse("2026-03-29T06:00Z"),
  );
  const secondFold = Date.parse("2026-10-25T01:15:00Z");
  expect(quietUntil(secondFold, "Europe/London", { start: "22:00", end: "01:30" })).toBe(
    Date.parse("2026-10-25T01:30:00Z"),
  );
  expect(quietUntil(now, "UTC", { start: "20:00", end: "21:30" })).toBe(now + hour / 2);
});

test("dashboard echoes, asynchronous results and agent actions differ", () => {
  const echo = { ...context, actorKind: "user", door: "trpc" } as const;
  expect(deliveryPlans({ ...service, type: "sync_notice", asynchronous: false }, echo)).toEqual([]);
  expect(deliveryPlans(service, echo)).toMatchObject([
    { channel: "email", status: "held", reason: "quiet_hours", scheduledFor: now + 10 * hour },
  ]);
  expect(deliveryPlans(security, echo)).toMatchObject([
    { channel: "email", status: "pending", scheduledFor: now },
  ]);
  expect(deliveryPlans(legal, echo)).toMatchObject([{ channel: "email", combineKey: null }]);
  expect(
    deliveryPlans(
      { ...service, asynchronous: false },
      { ...echo, actorKind: "agent", door: "mcp" },
    ),
  ).toHaveLength(1);
  expect(
    deliveryPlans(
      { ...service, combine: { key: () => "bills:day", wait: 10 } },
      {
        ...context,
        preferences: { ...prefs, quiet_hours: false },
        overrides: [{ channel: "push", enabled: true }],
      },
    ),
  ).toMatchObject(
    ["email", "push"].map((channel) => ({
      channel,
      status: "held",
      reason: "combine_wait",
      scheduledFor: now + 600000,
      combineKey: "bills:day",
    })),
  );
});

test("history never produces Transaction notices and large spend uses local calendar days", () => {
  for (const origin of ["import", "first_sync", "relink", "base_currency_recompute"] as const) {
    for (const type of [
      "large_spend",
      "series_missed",
      "envelope_overspent",
      "duplicate_found",
      "transaction_needs_review",
      "receipt_match_suggested",
    ])
      expect(isNews(type, { origin, effectiveDate: "2026-10-24" }, now, "Europe/London")).toBe(
        false,
      );
    expect(isNews("import_completed", { origin }, now, "Europe/London")).toBe(true);
  }
  const fresh = { origin: "live", effectiveDate: "2026-10-21" } as const;
  expect(isNews("receipt_match_suggested", fresh, now, "Europe/London")).toBe(true);
  expect(isNews("large_spend", fresh, now, "Europe/London")).toBe(true);
  expect(isNews("large_spend", fresh, now, "Asia/Kolkata")).toBe(false);
  expect(isNews("large_spend", { ...fresh, rateMissing: true }, now, "Europe/London")).toBe(false);
  expect(isNews("large_spend", { origin: "live" }, now, "Europe/London")).toBe(false);
});

test("[control:B16B-CAP] the eleventh send is over the rolling Space and channel cap, with three exemptions", () => {
  const send = { spaceId: "one", channel: "email", at: now } as const;
  const previous = Array.from({ length: 10 }, (_, i) => ({ ...send, at: now - i * hour }));
  expect(atCapacity(service, send, previous)).toBe(true);
  expect(atCapacity(service, send, [...previous.slice(1), { ...send, at: now - 24 * hour }])).toBe(
    false,
  );
  expect(atCapacity(service, { ...send, channel: "push" }, previous)).toBe(false);
  expect(atCapacity(service, { ...send, spaceId: "two" }, previous)).toBe(false);
  for (const row of [security, legal, { ...service, priority: 1 } as const])
    expect(atCapacity(row, send, previous)).toBe(false);
});

test.each(["duplicate_found", "transaction_needs_review"])("daily %s stays in app", (type) => {
  const row = requireDefinition(type);
  expect(row).toMatchObject({
    priority: 3,
    class: "service",
    entityScope: "transactions.read",
    email: "off",
    push: "off",
  });
  expect(row.combine?.wait).toBe(24 * 60);
  expect(row.combine?.key({})).toBe(type);
  expect(isNews(type, { origin: "live" }, now, "Etc/UTC")).toBe(true);
  expect(deliveryPlans(row, context)).toEqual([]);
  for (const channel of ["email", "push"] as const) {
    expect(changeCell(row, channel, true)).toMatchObject({ kind: "refused", reason: "locked" });
    expect(channelEnabled(row, channel, [{ channel, enabled: true }])).toBe(false);
  }
});

test("a daily notice changes at local midnight even when the UTC day stays the same", () => {
  const row = requireDefinition("duplicate_found");
  const day = (at: string) => noticeKey(row, "source", {}, Date.parse(at), "Europe/Berlin");
  expect(day("2026-10-23T21:59:00Z")).toBe("duplicate_found:2026-10-23");
  expect(day("2026-10-23T22:00:00Z")).toBe("duplicate_found:2026-10-24");
});

test("[control:B20-COMBINE] both sources wait together through local quiet hours and reject stale dates", () => {
  for (const type of ["bill_due", "invoice_due"]) {
    const row = requireDefinition(type);
    const dueDate = "2026-10-28";
    expect(deliveryPlans(row, { ...context, payload: { dueDate } })).toEqual(
      (["email", "push"] as const).map((channel) => ({
        channel,
        combineKey: "bills:2026-10-28",
        scheduledFor: Date.parse("2026-10-25T07:00:00Z"),
        detail: "minimal",
        status: "held",
        reason: "quiet_hours",
      })),
    );
    expect(
      deliveryPlans(row, {
        ...context,
        preferences: { ...prefs, quiet_hours: false },
        payload: { dueDate },
      })[0]?.scheduledFor,
    ).toBe(now + 600000);
    expect(row.stillRelevant?.({ dueDate, expectedDate: dueDate, status: "expected" })).toBe(true);
    expect(row.stillRelevant?.({ dueDate, expectedDate: "2026-10-29", status: "expected" })).toBe(
      false,
    );
    expect(row.stillRelevant?.({ dueDate, expectedDate: dueDate, status: "paid" })).toBe(false);
    expect(isNews(type, { origin: "import" }, now, "Etc/UTC")).toBe(false);
  }
});
