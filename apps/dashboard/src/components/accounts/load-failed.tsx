"use client";

import { Button, buttonVariants } from "@sumdoor/ui/components/button";
import { Popover, PopoverContent, PopoverTrigger } from "@sumdoor/ui/components/popover";
import { StatusChip } from "@sumdoor/ui/components/status-chip";
import { cn, focusRing } from "@sumdoor/ui/lib/utils";
import { useTranslations } from "next-intl";

import { refusalOf } from "./refusal";

export function LoadFailed({
  message,
  queries,
  onRetry,
}: {
  readonly message: string;
  readonly queries: readonly { readonly error: unknown }[];
  readonly onRetry: () => void;
}) {
  const t = useTranslations();
  const requestId = queries
    .map(({ error }) => refusalOf(error)?.requestId)
    .find((found) => found !== undefined);
  const chip = <StatusChip word={t("status.error")} variant="danger" />;
  return (
    <div role="alert" className="flex flex-wrap items-center gap-3 text-sm">
      {requestId === undefined ? (
        chip
      ) : (
        <Popover modal={false}>
          <PopoverTrigger className={cn(buttonVariants({ variant: "ghost", size: "chip" }), "p-0")}>
            {chip}
          </PopoverTrigger>
          <PopoverContent
            aria-label={t("status.error")}
            collisionPadding={16}
            className={cn("max-w-(--available-width) wrap-anywhere text-sm", focusRing)}
          >
            <code>{requestId}</code>
          </PopoverContent>
        </Popover>
      )}
      <span>{message}</span>
      <Button type="button" variant="outline" size="sm" onClick={onRetry}>
        {t("ledger.accounts.retry")}
      </Button>
    </div>
  );
}
