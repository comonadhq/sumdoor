import { describe, expect, test } from "bun:test";

import { databaseUrlFrom } from "./harness";

const CI_STACK = "postgresql://sumdoor_api:sumdoor_api@127.0.0.1:54822/postgres";

describe("the database the api tests write to", () => {
  test("is the URL that DATABASE_URL names", () => {
    expect(
      databaseUrlFrom({ DATABASE_URL: "postgresql://x@127.0.0.1:56722/postgres", CI: "true" }),
    ).toBe("postgresql://x@127.0.0.1:56722/postgres");
  });

  test("is the runner's stack in CI when DATABASE_URL is unset", () => {
    expect(databaseUrlFrom({ CI: "true" })).toBe(CI_STACK);
  });

  test("refuses outside CI when DATABASE_URL is unset, so a lane never writes to the shared stack", () => {
    expect(() => databaseUrlFrom({})).toThrow("DATABASE_URL is unset");
    expect(() => databaseUrlFrom({ DATABASE_URL: " " })).toThrow("DATABASE_URL is unset");
  });
});
