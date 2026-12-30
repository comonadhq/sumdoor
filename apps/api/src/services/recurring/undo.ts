import { recurringSeries as series } from "@sumdoor/db/schema";
import { createServerTranslator, SOURCE_LOCALE } from "@sumdoor/i18n";
import { and, eq } from "drizzle-orm";
import { z } from "zod";

import { defineUndo } from "../notifications/events";
import { withRecurringWrite } from "./write";

const t = createServerTranslator({ locale: SOURCE_LOCALE, namespace: "recurring" });
const stale = { ok: false, refusal: { code: "CONFLICT", reason: "undo_stale" } } as const;
const decision = z.discriminatedUnion("op", [
  z.object({ op: z.literal("confirm") }),
  z.object({
    op: z.literal("mute"),
    previous: z.enum(["early_detection", "mature", "tombstoned"]),
  }),
]);

export function seriesUndo(op: "confirm" | "mute") {
  return defineUndo({
    requiredScope: "recurring.write",
    schema: z.object({ payload: z.object({ seriesId: z.guid() }), undo: decision }),
    effect: () => (op === "confirm" ? t("undo.confirm") : t("undo.mute")),
    async check(db, spaceId, { payload: { seriesId }, undo }) {
      if (undo.op !== op) return stale;
      const current = and(
        eq(series.spaceId, spaceId),
        eq(series.id, seriesId),
        op === "confirm" ? eq(series.userConfirmed, true) : eq(series.status, "muted"),
      );
      const [row] = await db.select({ id: series.id }).from(series).where(current);
      return row ? { ok: true, prepared: current } : stale;
    },
    async inverse(db, spaceId, { undo }, _hooks, current) {
      const [row] = await withRecurringWrite(db, spaceId, (write) =>
        write
          .update(series)
          .set(undo.op === "confirm" ? { userConfirmed: false } : { status: undo.previous })
          .where(current)
          .returning({ id: series.id }),
      );
      return row ? { ok: true, events: [] } : stale;
    },
  });
}
