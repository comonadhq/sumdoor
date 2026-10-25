import { describe, expect, test } from "bun:test";
import { type AuthOutcome, authOutcome } from "./auth-outcome";

describe("authOutcome", () => {
  test.each<[string, { readonly status: number | undefined } | null, AuthOutcome]>([
    ["an answer with no error is ok", null, "ok"],
    ["the lowest client status is a refusal", { status: 400 }, "refused"],
    ["the highest client status is a refusal", { status: 499 }, "refused"],
    ["a server failure is unavailable", { status: 500 }, "unavailable"],
    ["a request that got no answer is unavailable", { status: 0 }, "unavailable"],
    ["an error raised before the request is unavailable", { status: undefined }, "unavailable"],
  ])("%s", (_case, error, expected) => {
    expect(authOutcome(error)).toBe(expected);
  });
});
