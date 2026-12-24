"use client";

import { Sheet, SheetContent } from "@sumdoor/ui/components/sheet";
import { type ComponentType, useState } from "react";

import { useSheet } from "../../hooks/use-sheet";
import { type SheetProps, SHEETS } from "./registry";

type OpenSheet = SheetProps & { readonly Content: ComponentType<SheetProps> };

export function GlobalSheetsProvider() {
  const { sheet, id, close } = useSheet();
  const [lastOpen, setLastOpen] = useState<OpenSheet | null>(null);
  const Content = SHEETS.find((registration) => registration.id === sheet)?.component;

  if (Content !== undefined && (lastOpen?.Content !== Content || lastOpen.id !== id)) {
    setLastOpen({ Content, id });
  }

  return (
    <Sheet
      side="right"
      open={Content !== undefined}
      onOpenChange={(open) => {
        if (!open) void close();
      }}
    >
      <SheetContent>
        {lastOpen === null ? null : (
          <div className="min-h-0 flex-1 overflow-y-auto">
            <lastOpen.Content id={lastOpen.id} />
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}
