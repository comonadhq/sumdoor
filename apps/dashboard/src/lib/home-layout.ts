import { z } from "zod";

import type { WidgetDefinition } from "../components/widgets/registry";
import { displayPreferencesOptedOut } from "./display-preferences";
import { COOKIE_MAX_AGE_SECONDS, readCookieValueFromDocument } from "./table-settings";

export const HOME_COOKIE = "sumdoor_home_layout";
const layout = z.strictObject({ v: z.literal(1), items: z.array(z.unknown()) });
const reportIds = ["money_flow", "cash_flow", "spending_by_category", "month_on_month"] as const;
export type ReportWidgetId = (typeof reportIds)[number];
const row = z.strictObject({
  id: z.enum(["safe_to_spend", "upcoming_bills", ...reportIds, "net_worth"]),
  span: z.literal([4, 8, 12]),
  hidden: z.boolean(),
  period: z.enum(["month", "this_month"]).optional(),
});
export type HomeItem = z.output<typeof row>;
export type WidgetId = HomeItem["id"];
export type HomePeriod = NonNullable<HomeItem["period"]>;
export type HomeDefault = Pick<WidgetDefinition, "id" | "defaultSpan" | "defaultOn">;

export function defaultLayout(widgets: readonly HomeDefault[]): HomeItem[] {
  return widgets
    .filter((widget) => widget.defaultOn)
    .map(({ id, defaultSpan }) => ({ id, span: defaultSpan, hidden: false }));
}

export function parseHomeLayout(cookies: string, widgets: readonly HomeDefault[]): HomeItem[] {
  const defaults = defaultLayout(widgets);
  if (displayPreferencesOptedOut(cookies)) return defaults;
  const cookie = readCookieValueFromDocument(cookies, HOME_COOKIE);
  if (!cookie) return defaults;
  let value: unknown;
  try {
    value = JSON.parse(cookie.startsWith("{") ? cookie : decodeURIComponent(cookie));
  } catch {
    return defaults;
  }
  const parsed = layout.safeParse(value);
  if (!parsed.success) return defaults;
  const items = new Map<WidgetId, HomeItem>();
  for (const raw of parsed.data.items) {
    const result = row.safeParse(raw);
    if (!result.success) continue;
    const { id } = result.data;
    if (!items.has(id) && widgets.some((widget) => widget.id === id)) items.set(id, result.data);
  }
  for (const item of defaults) if (!items.has(item.id)) items.set(item.id, item);
  return [...items.values()];
}

export const CLEAR_LAYOUT = HOME_COOKIE + "=; Path=/; Max-Age=0; SameSite=Lax";

export function layoutCookie(cookies: string, items: readonly HomeItem[] | null) {
  if (displayPreferencesOptedOut(cookies) || !items) return CLEAR_LAYOUT;
  const value = items.map(({ id, span, hidden, period }) =>
    row.parse({ id, span, hidden, period }),
  );
  return (
    HOME_COOKIE +
    "=" +
    encodeURIComponent(JSON.stringify({ v: 1, items: value })) +
    "; Path=/; Max-Age=" +
    COOKIE_MAX_AGE_SECONDS +
    "; SameSite=Lax"
  );
}
