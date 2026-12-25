import { expect, test } from "bun:test";

import { createToday } from "../api/today";
import { resolveMcpInstructions } from "./server";

test("an invalid stored time zone gives the UTC date and keeps the locale and base currency", () => {
  const dayIn = createToday({
    env: {},
    now: () => new Date("2026-11-25T00:30:00Z"),
    onIgnoredPin: () => {},
  });

  expect(
    resolveMcpInstructions(
      { locale: "en-US", timezone: "Mars/Olympus", baseCurrency: "USD" },
      dayIn,
    ),
  ).toBe(
    "Sumdoor personal finance MCP server. Today is 2026-11-25. User locale: en-US. User timezone: UTC. Space base currency: USD. Use the Space base currency rather than guessing a currency.",
  );
});
