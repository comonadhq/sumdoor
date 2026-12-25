"use client";

import { Button } from "@sumdoor/ui/components/button";
import { EmptyState } from "@sumdoor/ui/components/empty-state";
import { useTranslations } from "next-intl";

export function CategoriesNoneYet({ onCreate }: { readonly onCreate: () => void }) {
  const t = useTranslations("categories");
  return (
    <EmptyState
      variant="none_yet"
      title={t("empty.noneYet")}
      action={
        <Button type="button" variant="outline" size="sm" onClick={onCreate}>
          {t("create.open")}
        </Button>
      }
    />
  );
}
