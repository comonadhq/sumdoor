import { StatusChip } from "@sumdoor/ui/components/status-chip";
import { useTranslations } from "next-intl";

import type { Preview } from "../import/contract";

type Match = NonNullable<Preview["overlaps"]>[number];

export function OverlapEvidence({
  tier,
  evidence,
}: {
  tier: Match["tier"] | 3;
  evidence: Match["evidence"];
}) {
  const t = useTranslations("ledger.review");
  return (
    <div data-slot="overlap-evidence" className="flex flex-wrap items-center gap-x-3 gap-y-1">
      <StatusChip
        variant="info"
        word={tier === 4 ? t("exact") : tier === 5 ? t("fuzzy") : t("flagged")}
      />
      <span className="text-sm">
        {t("evidence", {
          days: evidence.daysApart,
          similarity: evidence.descriptorSimilarity.toFixed(2),
        })}
      </span>
    </div>
  );
}
