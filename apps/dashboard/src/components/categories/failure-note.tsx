"use client";

import { Button, buttonVariants } from "@sumdoor/ui/components/button";
import { Popover, PopoverContent, PopoverTrigger } from "@sumdoor/ui/components/popover";
import { StatusChip } from "@sumdoor/ui/components/status-chip";
import { cn, focusRing } from "@sumdoor/ui/lib/utils";
import { useTranslations } from "next-intl";

import type { DoorFailure } from "./door-types";

export function FailureNote({
  failure,
  message,
  onRetry,
}: {
  readonly failure: DoorFailure;
  readonly message: string;
  readonly onRetry?: () => void;
}) {
  const t = useTranslations();
  const requestId = failure.data?.requestId;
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
      <span className="min-w-0 flex-1 basis-40">{message}</span>
      {onRetry === undefined ? null : (
        <Button type="button" variant="outline" size="sm" onClick={onRetry}>
          {t("categories.failure.retry")}
        </Button>
      )}
    </div>
  );
}
