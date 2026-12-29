import { TRANSACTION_KINDS } from "@sumdoor/db/vocabularies";
import { z } from "zod";

export const RULE_SNAPSHOT = z.union([
  z.strictObject({
    baseAmountMinor: z.int(),
    baseCurrency: z.string(),
    fxRate: z.string(),
    fxRateDate: z.iso.date(),
  }),
  z.strictObject({
    baseAmountMinor: z.null(),
    baseCurrency: z.null(),
    fxRate: z.null(),
    fxRateDate: z.null(),
  }),
]);
export const RULE_DERIVED = z.strictObject({
  kind: z.enum(TRANSACTION_KINDS),
  refundOfId: z.guid().nullable(),
  snapshot: RULE_SNAPSHOT,
});
