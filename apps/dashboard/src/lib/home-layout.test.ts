import { expect, test } from "bun:test";

import { ZodError } from "zod";

import { resolveHomeWidgets } from "../components/widgets/registry";
import { DISPLAY_OPT_OUT } from "./display-preferences";
import {
  CLEAR_LAYOUT,
  defaultLayout,
  HOME_COOKIE,
  layoutCookie,
  parseHomeLayout,
} from "./home-layout";

const widgets = resolveHomeWidgets();
const defaults = defaultLayout(widgets);
const cookie = (value: unknown) => HOME_COOKIE + "=" + encodeURIComponent(JSON.stringify(value));
const read = (cookies: string) => parseHomeLayout(cookies, widgets);
const saved = { id: "cash_flow", span: 12, hidden: false, period: "this_month" } as const;

test("[control:HOME-LAYOUT] only known IDs, valid spans and periods survive a v1 read", () => {
  for (const malformed of [
    "",
    HOME_COOKIE + "=%xx",
    cookie(null),
    cookie({ v: 0, items: [saved] }),
    cookie({ v: 1, items: {} }),
  ])
    expect(read(malformed)).toEqual(defaults);
  expect(
    read(
      cookie({
        v: 1,
        items: [
          { ...saved, id: "get_started" },
          { ...saved, id: "unknown" },
          { ...saved, span: 5 },
          { ...saved, period: "yesterday" },
          { ...saved, name: "secret" },
          saved,
          { ...saved, span: 4 },
        ],
      }),
    ),
  ).toEqual([saved, ...defaults]);
  const rows = [saved, ...defaults];
  expect(read(layoutCookie("", rows))).toEqual(rows);
  expect(layoutCookie("", null)).toBe(CLEAR_LAYOUT);
  expect(read(CLEAR_LAYOUT)).toEqual(defaults);
});

test("[control:HOME-PRIVACY] opt-out overrides saved rows, expires at the root and needs a fresh choice", () => {
  const stored = layoutCookie("", [saved]);
  const blocked = stored + "; " + DISPLAY_OPT_OUT + "=1";
  expect(read(blocked)).toEqual(defaults);
  expect(layoutCookie(blocked, defaults)).toBe(CLEAR_LAYOUT);
  expect(CLEAR_LAYOUT).toContain("Path=/; Max-Age=0");
  expect(read("")).toEqual(defaults);
  expect(read(layoutCookie("", [saved]))[0]).toEqual(saved);
  const extra = { ...saved, name: "secret", amountMinor: 98765 };
  expect(layoutCookie("", [extra])).toEqual(stored);
});

test("[control:HOME-WRITE] the cookie writer rejects an unknown widget ID at runtime", () => {
  const unknown = { ...saved };
  Reflect.set(unknown, "id", "unknown");
  expect(() => layoutCookie("", [unknown])).toThrow(ZodError);
});
