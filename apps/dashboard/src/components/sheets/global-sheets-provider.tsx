"use client";

import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@nech/ui/components/sheet";
import { useTranslations } from "next-intl";
import { useQueryState } from "nuqs";
import { shellSheetParser } from "../../lib/search-params/shell";

export function GlobalSheetsProvider() {
  const [sheet, setSheet] = useQueryState("sheet", shellSheetParser);
  const t = useTranslations("shell.sheets");

  return (
    <Sheet
      open={sheet !== null}
      onOpenChange={(open) => {
        if (!open) void setSheet(null);
      }}
    >
      <SheetContent side="right" className="p-6">
        <SheetHeader>
          <SheetTitle>{t("quickSheetTitle")}</SheetTitle>
          <SheetDescription>{t("quickSheetBody")}</SheetDescription>
        </SheetHeader>
      </SheetContent>
    </Sheet>
  );
}
