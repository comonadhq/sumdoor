import { expect, test } from "bun:test";

import type { DoorCode } from "./door-types";
import { failureKey } from "./failure";

const refusedWith = (code: DoorCode, reason?: string) =>
  failureKey({
    data: { code, requestId: "r-1", ...(reason === undefined ? {} : { reason }) },
  });

test("[control:B10-S4-REASON] a known reason of the Door has its own sentence", () => {
  expect([
    refusedWith("CONFLICT", "category_exists"),
    refusedWith("CONFLICT", "onboarding_incomplete"),
    refusedWith("BAD_REQUEST", "name: the name is too long"),
    refusedWith("BAD_REQUEST", "parentId: no Category that this one can go under has this id"),
  ]).toEqual([
    "categories.failure.nameTaken",
    "status.reason.onboardingIncomplete",
    "categories.failure.name",
    "categories.failure.parent",
  ]);
});

test("a reason that the dashboard does not know gives the sentence of its code", () => {
  expect([
    refusedWith("CONFLICT", "undo_stale"),
    refusedWith("BAD_REQUEST", "the input could not be read"),
    refusedWith("FORBIDDEN"),
    refusedWith("SERVICE_UNAVAILABLE"),
  ]).toEqual([
    "categories.failure.refused",
    "categories.failure.refused",
    "categories.failure.gone",
    "categories.failure.notSaved",
  ]);
});

test("a request that got no answer says that the change is not saved", () => {
  expect(failureKey({ data: undefined })).toBe("categories.failure.notSaved");
});
