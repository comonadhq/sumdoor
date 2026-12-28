import { expect, spyOn, test } from "bun:test";

import { NOTIFICATION_DEFINITIONS, requireDefinition } from "@sumdoor/notifications/registry";

import { unsubscribeHeaders } from "../transport";
import { signSubscription, verifySubscription } from "../unsubscribe";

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
