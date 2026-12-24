"use client";

import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@sumdoor/ui/components/sheet";
import { useTranslations } from "next-intl";

import { useSheet } from "../../hooks/use-sheet";
import { SHEETS } from "./registry";

export function GlobalSheetsProvider() {
  const { sheet, close } = useSheet();
  const t = useTranslations("shell.sheets");
  const Content = SHEETS.find(({ id }) => id === sheet)?.component;

  return (
    <Sheet
      side="right"
      open={sheet !== null}
      onOpenChange={(open) => {
        if (!open) void close();
      }}
    >
      <SheetContent>
        {Content !== undefined ? (
          <div className="min-h-0 flex-1 overflow-y-auto">
            <Content />
          </div>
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
