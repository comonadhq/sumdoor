import { describe, expect, mock, test } from "bun:test";

import { enGB } from "@sumdoor/i18n";
import { createTranslator } from "next-intl";
import { type ReactNode, use } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import type { WidgetDefinition } from "./registry";

mock.module("next-intl/server", () => ({
  getTranslations: async () => createTranslator({ locale: "en-GB", messages: enGB }),
}));

const { WidgetSlot } = await import("./slot");

const PENDING = new Promise<string>(() => {});

function PendingFigure() {
  return <p>{use(PENDING)}</p>;
}

function netWorth(render: WidgetDefinition["render"]): WidgetDefinition {
  return {
    id: "net_worth",
    titleKey: "shell.home.widgets.netWorth",
    block: "B23",
    door: null,
    input: null,
    render,
    defaultSpan: 4,
    height: 280,
    defaultOn: true,
  };
}

async function slotMarkup(render: (() => ReactNode) | null): Promise<string> {
  return renderToStaticMarkup(await WidgetSlot({ widget: netWorth(render) }));
}

const SLOT_OPEN =
  '<article data-slot="widget-slot" data-widget-id="net_worth" style="height:280px" class="flex flex-col justify-between rounded-md border border-border bg-card p-5 md:col-span-4"><header class="flex items-center justify-between gap-2"><h2 class="text-sm font-medium text-foreground">Net worth</h2>';

describe("WidgetSlot", () => {
  test("is a module with no client directive, so a render function stays on the server", async () => {
    const source = await Bun.file(new URL("./slot.tsx", import.meta.url)).text();

    expect(source).not.toMatch(/^\s*["']use client["']/m);
  });

  test("renders a placeholder with its status word and the Block that fills it", async () => {
    expect(await slotMarkup(null)).toBe(
      `${SLOT_OPEN}<span data-slot="status-chip" class="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md text-xs font-medium min-h-7 text-neutral-ink bg-neutral-soft px-2"><span aria-hidden="true" class="size-1.5 rounded-full bg-current"></span>Not available</span></header><p class="text-xs text-muted-foreground">Lands in B23</p></article>`,
    );
  });

  test("renders a registered widget in place of the status word and the Block", async () => {
    expect(await slotMarkup(() => <p>figure</p>)).toBe(
      `${SLOT_OPEN}</header><p>figure</p></article>`,
    );
  });

  test("holds the title and the fixed height with a skeleton while a widget loads", async () => {
    expect(await slotMarkup(() => <PendingFigure />)).toBe(
      `${SLOT_OPEN}</header><div data-slot="skeleton" class="rounded-md bg-accent motion-safe:animate-pulse mt-4 min-h-0 flex-1"></div></article>`,
    );
  });
});
