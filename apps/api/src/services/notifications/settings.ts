import type { Db } from "@sumdoor/db/queries/db";
import { patchNotificationSettings } from "@sumdoor/db/queries/space-notification-settings";
import { currencies, notificationSettings as cells } from "@sumdoor/db/schema";
import {
  changeCell,
  channelEnabled,
  hasSpendCurrency,
  notificationPreferences,
  spendThresholdInput,
} from "@sumdoor/notifications/policy";
import { NOTIFICATION_DEFINITIONS } from "@sumdoor/notifications/registry";
import { and, eq } from "drizzle-orm";
import { z } from "zod";

import {
  notificationLocale,
  readNotificationPreferences,
  timeZone,
} from "../access/read-contracts";
import type { DomainEvent } from "./events";

const channel = z.enum(["email", "push"]);
const cell = z.strictObject({ type: z.string().min(1), channel, enabled: z.boolean() });
const fields = notificationPreferences.shape;
export const SETTINGS_PATCH = z
  .strictObject({
    cells: z.array(cell.extend({ enabled: z.boolean().nullable() })).optional(),
    preferences: z
      .strictObject({
        quiet_hours: fields.quiet_hours.removeDefault().nullish(),
        email_detail: fields.email_detail.removeDefault().nullish(),
        digest: fields.digest.nullable(),
        large_spend_threshold: spendThresholdInput.nullish(),
      })
      .optional(),
  })
  .refine((input) => Boolean(input.cells?.length || Object.keys(input.preferences ?? {}).length))
  .refine(
    ({ preferences }) =>
      !preferences?.large_spend_threshold || hasSpendCurrency(preferences.large_spend_threshold),
    { error: "unknown_currency" },
  );
export const SETTINGS = z.object({
  timeZone: z.string().nullable(),
  preferences: notificationPreferences,
  cells: z.array(cell.extend({ lock: z.enum(["locked_on", "never"]).nullable() })),
});

function defaultDigest(locale: string | null) {
  const region = locale ? new Intl.Locale(locale) : null;
  const weekday =
    region && "getWeekInfo" in region && typeof region.getWeekInfo === "function"
      ? z.object({ firstDay: z.int().min(1).max(7) }).parse(region.getWeekInfo()).firstDay
      : 1;
  return { weekday, hour: 8 };
}

export async function getSettings(db: Db, spaceId: string) {
  const preferences = await readNotificationPreferences(db, spaceId);
  if (!preferences) return null;
  const overrides = await db.select().from(cells).where(eq(cells.spaceId, spaceId));
  const matrix = [];
  for (const row of NOTIFICATION_DEFINITIONS.values()) {
    if (row.class === "legal") continue;
    for (const key of channel.options) {
      const mode = row.inAppOnly ? "never" : row[key];
      const lock = mode === "never" || mode === "locked_on" ? mode : null;
      matrix.push({
        type: row.type,
        channel: key,
        enabled: channelEnabled(
          row,
          key,
          overrides.filter((c) => c.type === row.type),
        ),
        lock,
      });
    }
  }
  const digest = preferences.digest ?? defaultDigest(await notificationLocale(db, spaceId));
  return SETTINGS.parse({
    timeZone: await timeZone(db, spaceId),
    preferences: { ...preferences, digest },
    cells: matrix,
  });
}

function planChanges(input: z.output<typeof SETTINGS_PATCH>) {
  const changes = [];
  const seen = new Set<string>();
  for (const { type, channel, enabled } of input.cells ?? []) {
    const definition = NOTIFICATION_DEFINITIONS.get(type);
    if (!definition) return { ok: false, reason: "unknown_type" } as const;
    const key = type + ":" + channel;
    if (seen.has(key)) return { ok: false, reason: "duplicate_cell" } as const;
    seen.add(key);
    const action = changeCell(definition, channel, enabled);
    if (action.kind === "refused") return { ok: false, reason: action.reason } as const;
    changes.push({
      type,
      channel,
      action,
      enabled: action.kind === "delete" ? channelEnabled(definition, channel, []) : action.enabled,
    });
  }
  changes.sort((a, b) => a.type.localeCompare(b.type) || a.channel.localeCompare(b.channel));
  return { ok: true, changes } as const;
}

export async function updateSettings(
  db: Db,
  spaceId: string,
  input: z.output<typeof SETTINGS_PATCH>,
) {
  const plan = planChanges(input);
  if (!plan.ok) return plan;
  const currency = input.preferences?.large_spend_threshold?.currency;
  if (currency !== undefined) {
    const [known] = await db
      .select({ code: currencies.code })
      .from(currencies)
      .where(eq(currencies.code, currency));
    if (!known) return { ok: false, reason: "unknown_currency" } as const;
  }
  const events: DomainEvent[] = [];
  if (input.preferences && (await patchNotificationSettings(db, spaceId, input.preferences))) {
    events.push({
      event: "notification.preferences_changed",
      keyParts: [spaceId],
      payload: { fields: Object.keys(input.preferences) },
      undo: null,
    });
  }
  for (const { type, channel, action, enabled } of plan.changes) {
    const changed =
      action.kind === "delete"
        ? await db
            .delete(cells)
            .where(
              and(eq(cells.spaceId, spaceId), eq(cells.type, type), eq(cells.channel, channel)),
            )
            .returning({ type: cells.type })
        : await db
            .insert(cells)
            .values({ spaceId, type, channel, enabled })
            .onConflictDoUpdate({
              target: [cells.spaceId, cells.type, cells.channel],
              set: { enabled },
              setWhere: eq(cells.enabled, !enabled),
            })
            .returning({ type: cells.type });
    if (changed.length)
      events.push({
        event: "notification.settings_changed",
        keyParts: [type, channel],
        payload: { type, channel, enabled },
        undo: null,
      });
  }
  return { ok: true, events } as const;
}
