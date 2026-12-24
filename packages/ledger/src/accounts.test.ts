import { describe, expect, test } from "bun:test";

import {
  type AccountChange,
  type AccountField,
  defaultClassification,
  judgeAccountChange,
} from "./accounts";

describe("defaultClassification", () => {
  test.each([
    ["checking", "asset"],
    ["savings", "asset"],
    ["credit_card", "liability"],
    ["loan", "liability"],
    ["mortgage", "liability"],
    ["investment", "asset"],
    ["crypto", "asset"],
    ["ewallet", "asset"],
    ["cash", "asset"],
    ["property", "asset"],
    ["vehicle", "asset"],
    ["pension", "asset"],
    ["other", "asset"],
  ] as const)("%s is an %s", (kind, classification) => {
    expect(defaultClassification(kind)).toBe(classification);
  });
});

const EVERY_FIELD: readonly AccountField[] = [
  "name",
  "walletId",
  "kind",
  "classification",
  "enabled",
];
const NO_CLASSIFICATION: readonly AccountField[] = ["name", "walletId", "kind", "enabled"];
const FED: readonly AccountField[] = ["walletId", "enabled"];

const CLASSIFICATION: AccountChange = { fields: ["classification"], becomesCash: false };
const TO_CASH: AccountChange = { fields: ["kind"], becomesCash: true };
const BOTH: AccountChange = { fields: ["kind", "classification"], becomesCash: true };
const WALLET_AND_ENABLED: AccountChange = { fields: ["walletId", "enabled"], becomesCash: false };

describe("judgeAccountChange", () => {
  test.each([
    {
      state: { connectionFed: false, manual: true, hasRows: false },
      changeable: EVERY_FIELD,
      refusals: [null, null, null],
    },
    {
      state: { connectionFed: false, manual: true, hasRows: true },
      changeable: NO_CLASSIFICATION,
      refusals: ["account_has_rows", null, "account_has_rows"],
    },
    {
      state: { connectionFed: false, manual: false, hasRows: false },
      changeable: EVERY_FIELD,
      refusals: [null, "account_not_manual", "account_not_manual"],
    },
    {
      state: { connectionFed: false, manual: false, hasRows: true },
      changeable: NO_CLASSIFICATION,
      refusals: ["account_has_rows", "account_not_manual", "account_not_manual"],
    },
    ...[true, false].flatMap((manual) =>
      [true, false].map((hasRows) => ({
        state: { connectionFed: true, manual, hasRows },
        changeable: FED,
        refusals: ["connection_fed", "connection_fed", "connection_fed"],
      })),
    ),
  ])("$state gives $changeable and $refusals", ({ state, changeable, refusals }) => {
    const verdicts = [CLASSIFICATION, TO_CASH, BOTH].map((change) =>
      judgeAccountChange(state, change),
    );
    expect(verdicts.map(({ refusal }): string | null => refusal)).toEqual([...refusals]);
    expect(judgeAccountChange(state, WALLET_AND_ENABLED)).toEqual({ changeable, refusal: null });
  });

  test("a Connection-fed Account refuses a new name", () => {
    expect(
      judgeAccountChange(
        { connectionFed: true, manual: false, hasRows: false },
        { fields: ["name"], becomesCash: false },
      ).refusal,
    ).toBe("connection_fed");
  });
});
