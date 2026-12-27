"use client";

import { SheetHeader, SheetTitle } from "@sumdoor/ui/components/sheet";
import { Skeleton } from "@sumdoor/ui/components/skeleton";
import { useTranslations } from "next-intl";

export function SheetLoading() {
  const t = useTranslations("ui");

  return (
    <div aria-busy="true" data-slot="sheet-loading">
      <SheetHeader>
        <SheetTitle className="sr-only">{t("loading")}</SheetTitle>
        <Skeleton className="h-6 w-1/2" />
      </SheetHeader>
      <div className="space-y-4 px-6">
        <Skeleton className="h-9 w-full" />
        <Skeleton className="h-9 w-full" />
        <Skeleton className="h-9 w-full" />
      </div>
    </div>
  );
}
