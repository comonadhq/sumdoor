import { describe, expect, test } from "bun:test";

import { type AuthAnswer, type AuthOutcome, authOutcome } from "./auth-outcome";

describe("authOutcome", () => {
  test.each<[string, AuthAnswer | null, AuthOutcome]>([
    ["an answer with no error is ok", null, "ok"],
    [
      "the lowest client status with a GoTrue code is a refusal",
      { name: "AuthApiError", status: 400, code: "validation_failed" },
      "refused",
    ],
    [
      "the highest client status with a GoTrue code is a refusal",
      { name: "AuthApiError", status: 499, code: "otp_expired" },
      "refused",
    ],
    [
      "a session GoTrue no longer has is a refusal",
      { name: "AuthSessionMissingError", status: 400, code: undefined },
      "refused",
    ],
    [
      "a client status from the gateway with no GoTrue code is unavailable",
      { name: "AuthApiError", status: 401, code: undefined },
      "unavailable",
    ],
    [
      "a server failure is unavailable",
      { name: "AuthRetryableFetchError", status: 500, code: undefined },
      "unavailable",
    ],
    [
      "a request that got no answer is unavailable",
      { name: "AuthRetryableFetchError", status: 0, code: undefined },
      "unavailable",
    ],
    [
      "an error raised before the request is unavailable",
      { name: "AuthUnknownError", status: undefined, code: undefined },
      "unavailable",
    ],
  ])("%s", (_case, error, expected) => {
    expect(authOutcome(error)).toBe(expected);
  });
});
