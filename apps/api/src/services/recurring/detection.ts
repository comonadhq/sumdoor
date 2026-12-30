import type { Db } from "@sumdoor/db/queries/db";
import { detect, type HistoryRow } from "@sumdoor/recurring";

import { recurringDetection } from "../access/read-contracts";
import { categoriesByIds } from "../enrichment/read-contracts";
import { recurringHistory } from "../ledger/read-contracts";
import { recordSeries } from "./series";

export async function detectSeries(db: Db, spaceId: string, asOf: string) {
  const mode = await recurringDetection(db, spaceId);
  if (!mode || mode === "off") return;
  const history: HistoryRow[] = [];
  let after: string | undefined;
  for (;;) {
    const page = await recurringHistory(db, spaceId, asOf, after);
    const last = page.at(-1);
    if (!last) break;
    after = last.id;
    const categories = await categoriesByIds(
      db,
      spaceId,
      page.flatMap((row) => (row.categoryId ? [row.categoryId] : [])),
    );
    const hints = new Map(categories.map((c) => [c.id, c]));
    for (const { destination, transferId, categoryId, amountMinor, ...row } of page) {
      if (amountMinor === null || (transferId && !destination)) continue;
      const category = categoryId ? hints.get(categoryId) : undefined;
      history.push({
        ...row,
        amountMinor: BigInt(amountMinor),
        amountAgnostic: category?.amountAgnostic,
        cadenceHint: category?.cadenceHint,
        ...(destination
          ? { leg: "debit", targetAccountId: destination }
          : { leg: "unpaired", targetAccountId: null }),
      });
    }
  }
  for (const proposal of detect({ history, asOf })) await recordSeries(db, spaceId, proposal);
}
