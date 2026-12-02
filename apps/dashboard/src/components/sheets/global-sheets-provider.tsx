"use client";

import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@sumdoor/ui/components/sheet";
import { useTranslations } from "next-intl";
import { useQueryState } from "nuqs";

import { shellSheetParser } from "../../lib/search-params/shell";
import { AddDataSheetContent } from "../add-data/sheet";

export function GlobalSheetsProvider() {
  const [sheet, setSheet] = useQueryState("sheet", shellSheetParser);
  const t = useTranslations("shell.sheets");

  return (
    <Sheet
      side="right"
      open={sheet !== null}
      onOpenChange={(open) => {
        if (!open) void setSheet(null);
      }}
    >
      <SheetContent>
        {sheet === "add-data" ? (
          <AddDataSheetContent />
        ) : (
          <SheetHeader>
            <SheetTitle>{t("quickSheetTitle")}</SheetTitle>
            <SheetDescription>{t("quickSheetBody")}</SheetDescription>
          </SheetHeader>
        )}
      </SheetContent>
    </Sheet>
  );
}
