"use client";

import { SheetDescription, SheetHeader, SheetTitle } from "@sumdoor/ui/components/sheet";
import { useTranslations } from "next-intl";

import { ADD_DATA_OPTIONS } from "./registry";

export function AddDataSheetContent() {
  const t = useTranslations("shell.addData");

  return (
    <div className="space-y-6" data-slot="add-data-sheet">
      <SheetHeader>
        <SheetTitle>{t("title")}</SheetTitle>
        <SheetDescription>{t("body")}</SheetDescription>
      </SheetHeader>

      {ADD_DATA_OPTIONS.length === 0 ? (
        <div className="rounded-md border border-border bg-muted/40 p-4 text-sm text-muted-foreground">
          {t("emptyTitle")}
        </div>
      ) : (
        <div className="space-y-3">
          {ADD_DATA_OPTIONS.map((option) => (
            <div key={option.id}>{option.render()}</div>
          ))}
        </div>
      )}
    </div>
  );
}
