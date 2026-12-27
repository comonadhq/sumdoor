"use client";

import { Button } from "@sumdoor/ui/components/button";
import { useTranslations } from "next-intl";

import { CSV_IMPORT_AVAILABLE } from "./csv-availability";

export function CsvOption() {
  const t = useTranslations();
  if (CSV_IMPORT_AVAILABLE) return null;
  return (
    <div className="mx-6 space-y-3 rounded-md border border-border p-4">
      <p className="text-sm text-muted-foreground">{t("onboarding.firstData.csvUnavailable")}</p>
      <Button type="button" variant="outline" disabled>
        {t("ledger.empty.transactions.action")}
      </Button>
    </div>
  );
}
