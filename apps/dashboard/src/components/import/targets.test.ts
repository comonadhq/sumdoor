import { expect, test } from "bun:test";

import { applyCreatedAccount } from "./targets";

test("each new account replaces a skipped target once and keeps other currencies", () => {
  const eur = { currency: "EUR", id: "daybook" };
  const usd = { currency: "USD", id: "travel" };
  const first = applyCreatedAccount({ selected: { USD: "" }, lastCreated: null }, eur);
  const second = applyCreatedAccount(first, usd);
  expect(second.selected).toEqual({ EUR: "daybook", USD: "travel" });
  const skipped = { ...second, selected: { ...second.selected, USD: "" } };
  expect(applyCreatedAccount(skipped, usd).selected).toEqual({ EUR: "daybook", USD: "" });
});
