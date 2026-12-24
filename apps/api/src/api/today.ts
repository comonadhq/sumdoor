import { isValidIsoCalendarDate } from "@sumdoor/jobs";

import { createApiLogger } from "../logger";

export type TodayEnv = Readonly<{
  NODE_ENV?: string | undefined;
  SUMDOOR_TODAY?: string | undefined;
}>;

export type Today = (timeZone?: string | null) => string;

type Pin =
  | { readonly kind: "unset" }
  | { readonly kind: "ignored" }
  | { readonly kind: "pinned"; readonly day: string }
  | { readonly kind: "invalid"; readonly value: string };

const DEFAULT_TIME_ZONE = "Etc/UTC";

function pinFrom(env: TodayEnv): Pin {
  const value = env.SUMDOOR_TODAY?.trim() ?? "";
  if (value === "") return { kind: "unset" };
  if (env.NODE_ENV === "production") return { kind: "ignored" };
  return isValidIsoCalendarDate(value)
    ? { kind: "pinned", day: value }
    : { kind: "invalid", value };
}

function calendarDate(at: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    calendar: "iso8601",
    numberingSystem: "latn",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(at);
  const valueOf = (type: "year" | "month" | "day") =>
    parts.find((part) => part.type === type)?.value ?? "";
  return `${valueOf("year")}-${valueOf("month")}-${valueOf("day")}`;
}

// Source: DS-162 (1) and (2).
export function createToday(deps: {
  readonly env: TodayEnv;
  readonly now: () => Date;
  readonly onIgnoredPin: () => void;
}): Today {
  let reported = false;
  return (timeZone) => {
    const pin = pinFrom(deps.env);
    switch (pin.kind) {
      case "pinned":
        return pin.day;
      case "invalid":
        throw new Error(`SUMDOOR_TODAY must be a calendar date as YYYY-MM-DD, got "${pin.value}"`);
      case "ignored":
        if (!reported) {
          reported = true;
          deps.onIgnoredPin();
        }
        break;
      case "unset":
        break;
      default: {
        const unknownPin: never = pin;
        return unknownPin;
      }
    }
    return calendarDate(deps.now(), timeZone ?? DEFAULT_TIME_ZONE);
  };
}

export const today: Today = createToday({
  env: process.env,
  now: () => new Date(),
  onIgnoredPin: () =>
    createApiLogger().error({ event: "pinned_day_ignored", variable: "SUMDOOR_TODAY" }),
});
