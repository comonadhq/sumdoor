import { describe, expect, test } from "bun:test";

import { LANE_PORTS } from "./lanes";
import { bootstrapEntries, generateEncryptionKey, parseEnv, renderEnv } from "./render";

const KEY = "0123456789abcdef".repeat(4);

test("[control:KEY-FORMAT] each generated encryption key is 32 random bytes in lowercase hex", () => {
  const keys = Array.from({ length: 100 }, generateEncryptionKey);
  expect(keys.filter((key) => !/^[0-9a-f]{64}$/.test(key))).toEqual([]);
  expect(new Set(keys).size).toBe(keys.length);
});

test("[control:LANE-KEY] a lane .env takes its own key over one that .env.example holds", () => {
  const rendered = renderEnv("SUMDOOR_ENCRYPTION_KEY=shared\n", "a", LANE_PORTS.a, () => KEY);
  if (!rendered.ok) throw new Error(rendered.problems.join("\n"));
  expect(rendered.text.match(/^SUMDOOR_ENCRYPTION_KEY=.*$/gm)).toEqual([
    `SUMDOOR_ENCRYPTION_KEY=${KEY}`,
  ]);
});

describe("bootstrapEntries", () => {
  const minted = new Map([["SUPABASE_URL", "http://127.0.0.1:54821"]]);

  test.each([
    ["no encryption key", "PORT=3502\n"],
    ["a blank encryption key", "SUMDOOR_ENCRYPTION_KEY=\n"],
    ["a quoted blank encryption key", 'SUMDOOR_ENCRYPTION_KEY=""\n'],
    ["an encryption key of spaces, which the api reads as blank", "SUMDOOR_ENCRYPTION_KEY=  \n"],
  ])("[control:BOOTSTRAP-FILL] adds a generated key to an .env with %s", (_, env) => {
    expect([...bootstrapEntries(parseEnv(env), minted, () => KEY)]).toEqual([
      ...minted,
      ["SUMDOOR_ENCRYPTION_KEY", KEY],
    ]);
  });

  test("[control:BOOTSTRAP-KEEP] leaves the encryption key that .env holds", () => {
    const env = parseEnv("SUMDOOR_ENCRYPTION_KEY=mine\n");
    expect([...bootstrapEntries(env, minted, () => KEY)]).toEqual([...minted]);
  });
});
