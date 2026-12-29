import { deepStrictEqual } from "node:assert";

import { z } from "zod";

const snapshotSchema = z.discriminatedUnion("status", [
  z.object({ status: z.enum(["pending", "running"]) }),
  z.object({
    status: z.literal("completed"),
    rows: z.array(
      z.object({
        id: z.uuid(),
        day: z.iso.date(),
        currency: z.literal("EUR"),
        amount: z.int(),
        batch: z.uuid(),
      }),
    ),
  }),
]);

export async function committedRows(
  snapshot: (space: string, batch: string) => Promise<unknown>,
  space: string,
  batch: string,
) {
  for (let attempt = 0; attempt < 40; attempt++) {
    const result = snapshotSchema.parse(await snapshot(space, batch));
    if (result.status === "completed") {
      deepStrictEqual(
        result.rows.map((row) => [row.batch, row.day, row.amount]),
        [
          [batch, "2026-10-05", 4200],
          [batch, "2026-10-06", -360],
          [batch, "2026-10-08", -1825],
        ],
      );
      return result.rows;
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error("The CSV did not commit");
}
