import { expect, test } from "bun:test";

import { gatewayOptions } from "./index";

test("[control:T33-ZERO-RETENTION] gatewayOptions keeps no data and allows only the two Anthropic routes", () => {
  expect(gatewayOptions()).toEqual({
    gateway: { zeroDataRetention: true, only: ["anthropic", "claudeaws"] },
  });
});

test("a subset narrows the routes and keeps zero data retention", () => {
  expect(gatewayOptions(["anthropic"])).toEqual({
    gateway: { zeroDataRetention: true, only: ["anthropic"] },
  });
});

test("one caller's change does not reach the next call", () => {
  gatewayOptions().gateway.only.pop();
  expect(gatewayOptions().gateway.only).toEqual(["anthropic", "claudeaws"]);
});
