"use client";

import { Button } from "@sumdoor/ui/components/button";
import { StatusChip } from "@sumdoor/ui/components/status-chip";
import { useTranslations } from "next-intl";

export function LoadFailed({
  message,
  onRetry,
}: {
  readonly message: string;
  readonly onRetry: () => void;
}) {
  const t = useTranslations();
  return (
    <div role="alert" className="flex flex-wrap items-center gap-3 text-sm">
      <StatusChip word={t("status.error")} variant="danger" />
      <span>{message}</span>
      <Button type="button" variant="outline" size="sm" onClick={onRetry}>
        {t("ledger.accounts.retry")}
      </Button>
    </div>
  );
}
