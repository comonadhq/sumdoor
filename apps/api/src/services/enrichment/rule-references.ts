import type { Db } from "@sumdoor/db/queries/db";

import { ruleReferencesExist } from "../ledger/read-contracts";
import { approvedMerchantsByIds } from "../platform/read-contracts";
import { categoriesByIds } from "./read-contracts";
import type { SavedRule } from "./rule-contract";

export async function ruleReferences(
  db: Db,
  spaceId: string,
  { conditions, actions }: Pick<SavedRule, "conditions" | "actions">,
) {
  const refs = (field: string, ...extra: (string | undefined)[]) => [
    ...new Set([
      ...conditions.all.flatMap((condition) =>
        condition.field === field && "values" in condition ? condition.values : [],
      ),
      ...extra.flatMap((id) => id ?? []),
    ]),
  ];
  const merchants = refs("merchantId", actions.merchantId);
  const categories = refs("categoryId", actions.categoryId);
  const tags = refs("tagId", ...(actions.addTagIds ?? []), ...(actions.removeTagIds ?? []));
  const resolved = await categoriesByIds(db, spaceId, categories);
  if (
    resolved.length !== categories.length ||
    (await approvedMerchantsByIds(db, merchants)).length !== merchants.length ||
    !(await ruleReferencesExist(db, spaceId, refs("accountId"), tags))
  )
    return null;
  return new Map(resolved.map((category) => [category.id, category.flowTypeDefault]));
}
