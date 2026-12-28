import { expect, test } from "bun:test";

import { enGB, type MessageTree } from "@sumdoor/i18n";

import { NOTIFICATION_DEFINITIONS, notificationMatrix, requireDefinition } from "./registry";

test("every slot resolves to a complete message", () => {
  for (const row of NOTIFICATION_DEFINITIONS.values()) {
    for (const key of Object.values(row.copyKey)) {
      let message: MessageTree | string | undefined = enGB;
      for (const part of key.split(".")) {
        if (typeof message !== "object") throw new Error(key);
        message = message[part];
      }
      expect(message).toBeString();
      expect(message).toBeTruthy();
    }
  }
});

test("a missing or repeated type cannot select a rule", () => {
  const row = requireDefinition("export_completed");
  expect(() => requireDefinition("missing")).toThrow("missing");
  expect(() => notificationMatrix([row, row])).toThrow("duplicate");
});

test("email locks belong to security and legal notices, which cannot lose their lock", () => {
  const service = requireDefinition("export_completed");
  expect(() => notificationMatrix([{ ...service, email: "locked_on" }])).toThrow();
  expect(() => notificationMatrix([{ ...service, class: "security" }])).toThrow();
  const legal = { ...service, class: "legal", email: "locked_on", priority: 1 } as const;
  expect(() =>
    notificationMatrix([{ ...legal, combine: { key: () => "group", wait: 10 } }]),
  ).toThrow();
  expect(() => notificationMatrix([{ ...legal, push: "on" }])).toThrow();
  expect(notificationMatrix([legal]).size).toBe(1);
});

test("Merchant decisions use dedicated notices for the submitter", () => {
  for (const decision of ["approved", "rejected"] as const) {
    const prefix = `ui.merchants.notice.${decision}` as const;
    expect(requireDefinition(`merchant_${decision}`).copyKey).toEqual({
      title: `${prefix}.title`,
      body: `${prefix}.body`,
      action: `${prefix}.action`,
    });
  }
});
