"use client";

import { Button } from "@sumdoor/ui/components/button";
import { useTranslations } from "next-intl";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useSyncExternalStore } from "react";

import { importNext } from "../../lib/search-params/import";
import { removeSheetParams } from "../../lib/search-params/sheet-url";

function subscribe(notify: () => void) {
  window.addEventListener("popstate", notify);
  window.addEventListener("hashchange", notify);
  return () => {
    window.removeEventListener("popstate", notify);
    window.removeEventListener("hashchange", notify);
  };
}

function returnSuffix() {
  const url = new URL(window.location.href);
  removeSheetParams(url.searchParams);
  return url.search + url.hash;
}

export function ImportOption() {
  const t = useTranslations("imports");
  const pathname = usePathname();
  const suffix = useSyncExternalStore(subscribe, returnSuffix, () => "");
  const next = pathname && importNext(pathname + suffix);
  const href = next ? "/import?" + new URLSearchParams({ next }) : "/import";
  return (
    <div className="mx-6 space-y-3 rounded-md border border-border p-4">
      <p className="text-sm text-muted-foreground">{t("option")}</p>
      <Button variant="outline" render={<Link href={href} />}>
        {t("title")}
      </Button>
    </div>
  );
}
