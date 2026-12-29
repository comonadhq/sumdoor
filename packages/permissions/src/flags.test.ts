import { expect, test } from "bun:test";

import { customSankey } from "./flags";

test("B15 selects the custom Sankey by default", () => {
  expect(customSankey).toEqual({ key: "custom_sankey", owner: "B15", default: true });
});
