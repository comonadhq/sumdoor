import { expect, test } from "bun:test";

import { displayPreferencesOptedOut } from "./display-preferences";

test("only an exact device opt-out suppresses display preferences", () => {
  const key = "sumdoor_display_prefs_opt_out";
  for (const other of ["", key + "=0", key + "=10", "other_" + key + "=1", "value=" + key + "=1"])
    expect(displayPreferencesOptedOut(other)).toBe(false);
  expect(displayPreferencesOptedOut("theme=dark; " + key + "=1; a=b")).toBe(true);
  expect(displayPreferencesOptedOut(key + "=0; " + key + "=1")).toBe(true);
});
