"use client";

import { StatusChip } from "@sumdoor/ui/components/status-chip";
import { cn } from "@sumdoor/ui/lib/utils";
import { useTranslations } from "next-intl";

import type { WidgetDefinition, WidgetSpan } from "./registry";

const SPAN_CLASS: Readonly<Record<WidgetSpan, string>> = {
  4: "md:col-span-4",
  8: "md:col-span-8",
  12: "md:col-span-12",
};

export function WidgetSlot({ widget }: { readonly widget: WidgetDefinition }) {
  const t = useTranslations();

  return (
    <article
      data-slot="widget-slot"
      data-widget-id={widget.id}
      style={{ height: widget.height }}
      className={cn(
        "flex flex-col justify-between rounded-md border border-border bg-card p-5",
        SPAN_CLASS[widget.defaultSpan],
      )}
    >
      <header className="flex items-center justify-between gap-2">
        <h2 className="text-sm font-medium text-foreground">{t(widget.titleKey)}</h2>
        {widget.render === null ? (
          <StatusChip word={t("status.notAvailable")} variant="neutral" />
        ) : null}
      </header>

      {widget.render !== null ? (
        widget.render()
      ) : (
        <p className="text-xs text-muted-foreground">
          {t("shell.home.widgets.landsIn", { block: widget.block })}
        </p>
      )}
    </article>
  );
}
