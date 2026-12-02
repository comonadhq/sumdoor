import { describe, expect, test } from "bun:test";

import { safeNext } from "./safe-next";

describe("safeNext", () => {
  test("keeps a same-origin path with its query", () => {
    expect(safeNext("/flow?month=2026-10")).toBe("/flow?month=2026-10");
  });

  test.each([
    ["an absolute URL on another origin", "https://evil.example/"],
    ["a protocol-relative URL", "//evil.example"],
    ["a backslash the URL parser reads as a slash", "/\\evil.example"],
    ["a dot segment that serializes to a protocol-relative path", "/.//evil.example"],
    ["a script URL", "javascript:alert(1)"],
  ])("refuses %s", (_case, raw) => {
    expect(safeNext(raw)).toBe("/");
  });

  test("answers the home page when there is no next", () => {
    expect(safeNext(null)).toBe("/");
  });
});
