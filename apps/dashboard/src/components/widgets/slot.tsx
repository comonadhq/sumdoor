import { Skeleton } from "@sumdoor/ui/components/skeleton";
import { StatusChip } from "@sumdoor/ui/components/status-chip";
import { cn } from "@sumdoor/ui/lib/utils";
import { getTranslations } from "next-intl/server";
import { Suspense } from "react";

import type { HomePeriod } from "../../lib/home-layout";
import type { WidgetDefinition, WidgetSpan } from "./registry";

const SPAN_CLASS: Readonly<Record<WidgetSpan, string>> = {
  4: "md:col-span-4",
  8: "md:col-span-8",
  12: "md:col-span-12",
};

export async function WidgetSlot({
  widget,
  span = widget.defaultSpan,
  period,
  hidden,
}: {
  readonly widget: WidgetDefinition;
  span?: WidgetSpan;
  period?: HomePeriod;
  hidden?: boolean;
}) {
  const t = await getTranslations();

  return (
    <article
      data-slot="widget-slot"
      data-widget-id={widget.id}
      style={{ height: widget.height }}
      className={cn(
        "flex flex-col justify-between rounded-md border border-border bg-card p-5",
        SPAN_CLASS[span],
      )}
    >
      <header className="flex items-center justify-between gap-2">
        <h2 className="text-sm font-medium text-foreground">{t(widget.titleKey)}</h2>
        {widget.render === null ? (
          <StatusChip word={t("status.notAvailable")} variant="neutral" />
        ) : null}
      </header>

      {widget.render !== null ? (
        <Suspense fallback={<Skeleton className="mt-4 min-h-0 flex-1" />}>
          {widget.render(period, hidden)}
        </Suspense>
      ) : (
        <p className="text-xs text-muted-foreground">
          {t("shell.home.widgets.landsIn", { block: widget.block })}
        </p>
      )}
    </article>
  );
}
