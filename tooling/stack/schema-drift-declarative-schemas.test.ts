import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { declarativeCheck } from "./schema-drift";
import {
  createScratchTracker,
  DECLARATIVE_TEST_TIMEOUT_MS,
  ONE_SIDE,
  ONE_SIDE_SQL,
  plant,
  PLANTS,
  settle,
  SLOW,
  unclaimed,
} from "./schema-drift.fixture";

const tracker = createScratchTracker();
afterAll(() => tracker.cleanup());

describe("check 1: schemas/ vs replayed migrations (planted in schemas/ only)", () => {
  let schemasSide: { value?: string[]; error?: string };

  beforeAll(async () => {
    const inSchemas = tracker.supabaseCopy("sumdoor-drift-schemas-side-");
    for (const p of PLANTS) plant(inSchemas, `schemas/${p.schema}`, p.rewrite);
    plant(inSchemas, "schemas/09_realtime.sql", (sql) => `${sql}\n${ONE_SIDE_SQL}`);
    schemasSide = await settle(() =>
      declarativeCheck({ supabaseDir: inSchemas, timeoutMs: DECLARATIVE_TEST_TIMEOUT_MS }),
    );
  }, SLOW);

  for (const p of [...PLANTS, ...ONE_SIDE]) {
    test(`${p.kind} is red`, () => {
      expect(schemasSide.error).toBeUndefined();
      expect((schemasSide.value ?? []).filter((s) => p.statement.test(s))).not.toEqual([]);
    });
  }

  test("the column added to schemas/ only comes back as the statement that adds it", () => {
    expect(
      (schemasSide.value ?? []).filter((s) =>
        /^ALTER TABLE "public"\."users"\s+ADD COLUMN "drift_planted" text$/.test(s),
      ),
    ).toHaveLength(1);
  });

  test("every statement belongs to exactly one planted kind [control:CUT-kept]", () => {
    expect(unclaimed(schemasSide.value ?? [], [...PLANTS, ...ONE_SIDE])).toEqual([]);
  });
});
