import { expect, spyOn, test } from "bun:test";
import { createHmac } from "node:crypto";

import { NOTIFICATION_DEFINITIONS, requireDefinition } from "@sumdoor/notifications/registry";

import { unsubscribeHeaders } from "../transport";
import {
  canUnsubscribe,
  currentSubscriptionKeyVersion,
  signSubscription,
  verifySubscription,
} from "../unsubscribe";

const space = crypto.randomUUID();
const old = crypto.randomUUID();
const next = crypto.randomUUID();
const types = ["export_completed"];

test("[control:B16B-ROTATE] rotation accepts both keys only in the dual verification window", () => {
  const token = signSubscription(old, space, types);
  const dual = `2:${next},1:${old}`;
  const current = signSubscription(dual, space, types);
  expect(verifySubscription(dual, token)).toEqual({ v: 1, spaceId: space, types });
  expect(verifySubscription(dual, current)).toEqual({ v: 2, spaceId: space, types });
  expect(verifySubscription(`2:${next}`, token)).toBeNull();
  expect(verifySubscription(`2:${next}`, current)).toMatchObject({ v: 2 });
  expect(verifySubscription(old, current)).toBeNull();
  expect(verifySubscription(undefined, token)).toBeNull();
  const forged = Buffer.from(
    JSON.stringify({ v: 1, spaceId: crypto.randomUUID(), types }),
  ).toString("base64url");
  expect(verifySubscription(old, token.replace(/^[^.]+/, forged))).toBeNull();
});

test("[control:B16B-PIN] signing with a pinned version preserves the token across rotation", () => {
  const token = signSubscription("1:oldsecret", space, types);
  const dual = "2:newsecret,1:oldsecret";
  const retry = signSubscription(dual, space, types, 1);
  expect(retry).toBe(token);
  expect(verifySubscription(dual, retry)).toEqual({ v: 1, spaceId: space, types });
  expect(() => signSubscription("2:newsecret", space, types, 1)).toThrow();
  expect(() => signSubscription("2:newsecret,1: ", space, types, 1)).toThrow();
});

test("signing skips invalid versions and blank keys", () => {
  const secret = "0:invalid,2: ,2147483648:overflow,3:valid";
  expect(currentSubscriptionKeyVersion(undefined)).toBeNull();
  expect(currentSubscriptionKeyVersion("-1:invalid,1: ")).toBeNull();
  expect(currentSubscriptionKeyVersion(secret)).toBe(3);
  expect(signSubscription(secret, space, types)).toBe(signSubscription("3:valid", space, types));
});

test("rotation tolerates spaces between key versions", () => {
  const token = signSubscription("1:oldkey", space, types);
  expect(verifySubscription("2:newkey, 1:oldkey", token)).toEqual({ v: 1, spaceId: space, types });
});

function signedPayload(payload: string) {
  const encoded = Buffer.from(payload).toString("base64url");
  const mac = createHmac("sha256", old).update(encoded).digest("base64url");
  return `${encoded}.${mac}`;
}

test.each([0, -1])("version %i cannot sign or verify an email action", (v) => {
  const secret = `${v}:${old}`;
  expect(
    verifySubscription(secret, signedPayload(JSON.stringify({ v, spaceId: space, types }))),
  ).toBeNull();
  expect(() => signSubscription(secret, space, types)).toThrow();
});

test("a signed non-JSON email payload is invalid", () => {
  expect(verifySubscription(old, signedPayload("not JSON"))).toBeNull();
});

test.each(["duplicate_found", "transaction_needs_review"])(
  "the in-app notice %s cannot authorise an email change",
  (type) => {
    const token = signSubscription(old, space, [type]);
    const headers = unsubscribeHeaders(old, "https://api.example.test", space, [type]);
    expect({
      allowed: canUnsubscribe(type),
      verified: verifySubscription(old, token) !== null,
      headers: Object.keys(headers),
    }).toEqual({ allowed: false, verified: false, headers: [] });
    expect(verifySubscription(old, signSubscription(old, space, [...types, type]))).toBeNull();
  },
);

test("[control:B16B-LOCK] no unsubscribe header or token authority for security or legal notices", () => {
  const original = new Map(NOTIFICATION_DEFINITIONS);
  const legal = {
    ...requireDefinition("api_key_created"),
    class: "legal",
    priority: 1,
    type: "legal_fixture",
  } as const;
  const lookup = spyOn(NOTIFICATION_DEFINITIONS, "get").mockImplementation((type) =>
    type === legal.type ? legal : original.get(type),
  );
  try {
    for (const type of [
      "api_key_created",
      "oauth_client_authorised",
      "base_currency_changed",
      legal.type,
    ]) {
      expect(unsubscribeHeaders(old, "https://api.example.test", space, [type])).toEqual({});
      expect(verifySubscription(old, signSubscription(old, space, [...types, type]))).toBeNull();
    }
    const headers = unsubscribeHeaders(old, "https://api.example.test", space, types);
    expect(headers).toEqual({
      "List-Unsubscribe": `<https://api.example.test/email/unsubscribe?t=${signSubscription(old, space, types)}>`,
      "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
    });
  } finally {
    lookup.mockRestore();
  }
});
