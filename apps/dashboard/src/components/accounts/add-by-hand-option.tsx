"use client";

import { Button } from "@sumdoor/ui/components/button";
import { useTranslations } from "next-intl";

import { useSheet } from "../../hooks/use-sheet";

export function AddByHandOption() {
  const t = useTranslations("ledger.addData");
  const { openCreateAccount } = useSheet();
  return (
    <div className="mx-6 space-y-3 rounded-md border border-border p-4">
      <p className="text-sm text-muted-foreground">{t("byHandBody")}</p>
      <Button type="button" variant="outline" onClick={() => void openCreateAccount()}>
        {t("byHandAction")}
      </Button>
    </div>
  );
}
