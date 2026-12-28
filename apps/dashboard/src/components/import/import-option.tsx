"use client";

import { Button } from "@sumdoor/ui/components/button";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";

import { removeSheetParams } from "../../lib/search-params/sheet-url";

export function ImportOption() {
  const t = useTranslations("imports");
  const router = useRouter();
  function open() {
    const url = new URL(window.location.href);
    removeSheetParams(url.searchParams);
    const next = url.pathname + url.search + url.hash;
    router.push("/import?" + new URLSearchParams({ next }));
  }
  return (
    <div className="mx-6 space-y-3 rounded-md border border-border p-4">
      <p className="text-sm text-muted-foreground">{t("option")}</p>
      <Button type="button" variant="outline" onClick={open}>
        {t("title")}
      </Button>
    </div>
  );
}
