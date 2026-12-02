import { beforeAll, describe, expect, test } from "bun:test";

import { declarativeCheck } from "./schema-drift";
import { DECLARATIVE_TEST_TIMEOUT_MS, settle, SLOW } from "./schema-drift.fixture";

describe("check 1: schemas/ vs replayed migrations (real tree)", () => {
  let real: { value?: string[]; error?: string };

  beforeAll(async () => {
    real = await settle(() => declarativeCheck({ timeoutMs: DECLARATIVE_TEST_TIMEOUT_MS }));
  }, SLOW);

  test("the real tree: zero statements", () => {
    expect(real).toEqual({ value: [] });
  });
});
