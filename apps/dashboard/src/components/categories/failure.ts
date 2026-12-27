import type { MessageKey } from "@sumdoor/i18n";

import type { DoorCode, DoorFailure } from "./door-types";

const CODE_KEYS = {
  UNAUTHORIZED: "categories.failure.signedOut",
  FORBIDDEN: "categories.failure.gone",
  SCOPE_REQUIRED: "categories.failure.notSaved",
  CAPABILITY_REQUIRED: "categories.failure.notSaved",
  BAD_REQUEST: "categories.failure.refused",
  NOT_FOUND: "categories.failure.gone",
  CONFLICT: "categories.failure.refused",
  CONFIRM_REQUIRED: "categories.failure.notSaved",
  RATE_LIMITED: "categories.failure.tooMany",
  SERVICE_UNAVAILABLE: "categories.failure.notSaved",
  INTERNAL: "categories.failure.notSaved",
} as const satisfies Record<DoorCode, MessageKey>;

const REASON_KEYS: ReadonlyMap<string, MessageKey> = new Map([
  ["category_exists", "categories.failure.nameTaken"],
  ["onboarding_incomplete", "status.reason.onboardingIncomplete"],
]);

// Source: ADR 0006 D7. The reason of a BAD_REQUEST starts with the refused field and a colon.
const FIELD_KEYS: ReadonlyMap<string, MessageKey> = new Map([
  ["name", "categories.failure.name"],
  ["parentId", "categories.failure.parent"],
]);

export function failureKey({ data }: DoorFailure): MessageKey {
  if (data === null || data === undefined) return "categories.failure.notSaved";
  const reason = data.reason ?? "";
  const named =
    data.code === "BAD_REQUEST"
      ? FIELD_KEYS.get(reason.split(":", 1)[0] ?? "")
      : REASON_KEYS.get(reason);
  return named ?? CODE_KEYS[data.code];
}
