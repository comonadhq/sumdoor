import { describe, expect, test } from "bun:test";

import { isNavItemActive } from "./nav";

describe("isNavItemActive", () => {
  test("matches root and prefixed root only for home", () => {
    expect(isNavItemActive("/", "/", "en-GB")).toBe(true);
    expect(isNavItemActive("/en-GB", "/", "en-GB")).toBe(true);
    expect(isNavItemActive("/en-GB/", "/", "en-GB")).toBe(true);
    expect(isNavItemActive("/transactions", "/", "en-GB")).toBe(false);
  });

  test("matches nested routes without false positives on child segment collisions", () => {
    expect(isNavItemActive("/en-GB/transactions", "/transactions", "en-GB")).toBe(true);
    expect(isNavItemActive("/en-GB/transactions/inbox", "/transactions", "en-GB")).toBe(true);
    expect(isNavItemActive("/en-GB/transactions/inbox", "/inbox", "en-GB")).toBe(false);
    expect(isNavItemActive("/settings/accounts", "/accounts", "en-GB")).toBe(false);
    expect(isNavItemActive("/settings/general", "/settings", "en-GB")).toBe(true);
  });

  test("marks only the nearest page of the manifest when one page is inside another", () => {
    expect(isNavItemActive("/settings/categories", "/settings/categories", "en-GB")).toBe(true);
    expect(isNavItemActive("/en-GB/settings/categories", "/settings", "en-GB")).toBe(false);
    expect(isNavItemActive("/settings/security", "/settings/categories", "en-GB")).toBe(false);
  });
});
