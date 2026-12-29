import type { Db } from "@sumdoor/db/queries/db";
import type { rules } from "@sumdoor/db/schema";

import { ruleReferencesExist } from "../ledger/read-contracts";
import { mergedMerchantWinners } from "../notifications/read-contracts";
import { approvedMerchantsByIds, lockApprovedMerchants } from "../platform/read-contracts";
import { categoriesByIds } from "./read-contracts";
import { RULE, type SavedRule } from "./rule-contract";

export function ruleDefinition(row: typeof rules.$inferSelect) {
  const { id, name, priority, active, effectiveFrom, conditions, actions } = row;
  return RULE.parse({ id, name, priority, active, effectiveFrom, conditions, actions });
}

export async function resolveRuleMerchants(db: Db, spaceId: string, saved: SavedRule[]) {
  const ids = new Set<string>();
  for (const { conditions, actions } of saved) {
    if (actions.merchantId) ids.add(actions.merchantId);
    for (const condition of conditions.all) {
      if (condition.field !== "merchantId") continue;
      for (const id of condition.values) ids.add(id);
    }
  }
  const winners = await mergedMerchantWinners(db, spaceId, [...ids]);
  if (!winners.size) return saved;
  const resolve = (id: string) => winners.get(id) ?? id;
  return saved.map(({ conditions, actions, ...rule }) => {
    const all = conditions.all.map((condition) =>
      condition.field === "merchantId"
        ? { ...condition, values: [...new Set(condition.values.map(resolve))] }
        : condition,
    );
    return RULE.parse({
      ...rule,
      conditions: { all },
      actions: actions.merchantId
        ? { ...actions, merchantId: resolve(actions.merchantId) }
        : actions,
    });
  });
}

export async function ruleReferences(
  db: Db,
  spaceId: string,
  { conditions, actions }: Pick<SavedRule, "conditions" | "actions">,
  mode: "write" | "preview",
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
  const approved =
    mode === "write"
      ? await lockApprovedMerchants(db, merchants)
      : (await approvedMerchantsByIds(db, merchants)).length === merchants.length;
  if (!approved) return null;
  const resolved = await categoriesByIds(db, spaceId, categories);
  if (
    resolved.length !== categories.length ||
    !(await ruleReferencesExist(db, spaceId, refs("accountId"), tags))
  )
    return null;
  return new Map(resolved.map((category) => [category.id, category.flowTypeDefault]));
}
