import { expect, test } from "bun:test";

import { validateDisabledTools } from "./api-keys";

test("[control:KEY-selection] tool validation keeps first occurrences and rejects the whole invalid selection", () => {
  const registry = new Set(["accounts_list", "profile_get"]);
  const ordered = ["profile_get", "accounts_list"];
  const repeated = [...ordered, ...ordered];
  expect(validateDisabledTools([], registry)).toEqual({ ok: true, tools: [] });
  expect(validateDisabledTools(repeated, registry)).toEqual({ ok: true, tools: ordered });
  expect(validateDisabledTools(repeated, registry)).toEqual(
    validateDisabledTools(ordered, registry),
  );
  expect(validateDisabledTools([...repeated, "missing_tool"], registry)).toEqual({
    ok: false,
    refusal: "unknown_tool",
    detail: 'disabledTools: unknown tool "missing_tool"',
  });
});
