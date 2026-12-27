"use client";

import { Button } from "@sumdoor/ui/components/button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@sumdoor/ui/components/sheet";
import { useQuery } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import { useCallback, useMemo, useState } from "react";

import { sanitizeTableSettings, type TableColumnDefaults } from "../../lib/table-settings";
import { useTRPC } from "../../trpc/client";
import type { CategoryPlacement } from "../categories/category-combobox";
import { CategoryPicker } from "../categories/category-picker";
import type { CurrentCategory } from "../categories/door-types";
import { CategoriesNoneYet } from "../categories/none-yet";
import { DataTable } from "../tables/core";

const DEMO_DEFAULTS: TableColumnDefaults = {
  order: ["select", "description", "category"],
  minWidths: { select: 44, description: 140, category: 180 },
  defaultWidths: { select: 44, description: 180, category: 260 },
  nonHideableIds: new Set(["select", "description", "category"]),
  stickyIds: new Set(["select"]),
};
const DEMO_SETTINGS = sanitizeTableSettings(undefined, DEMO_DEFAULTS);

const ROWS = [
  { id: "picker-row-1", description: "Octopus Energy" },
  { id: "picker-row-2", description: "Hotel in Lisbon" },
  { id: "picker-row-3", description: "Monzo Salary" },
] as const;
type RowId = (typeof ROWS)[number]["id"];
type Row = {
  readonly id: RowId;
  readonly description: string;
  readonly category: CurrentCategory | null;
};

const ABSENT: CurrentCategory = {
  id: "00000000-0000-4000-8000-00000000abcd",
  name: "Past holidays",
  icon: "umbrella",
  colour: "chart-6",
};

type Emitted = Readonly<Record<CategoryPlacement, string>>;

const NOTHING_EMITTED: Emitted = { sheet: "none", bulk: "none", cell: "none" };

export function CategoryPickerDemo() {
  const trpc = useTRPC();
  const { data } = useQuery(trpc.categories.list.queryOptions());
  const offered = data?.state === "ready" ? data.data : [];
  const [isSheetOpen, setIsSheetOpen] = useState(false);
  const [sheetChoice, setSheetChoice] = useState<string | null>(null);
  const [rowChoices, setRowChoices] = useState<ReadonlyMap<RowId, string>>(
    () => new Map([["picker-row-2", ABSENT.id]]),
  );
  const [emitted, setEmitted] = useState(NOTHING_EMITTED);
  const [openedRowId, setOpenedRowId] = useState<RowId | null>(null);
  const [createPresses, setCreatePresses] = useState(0);

  const currentOf = (id: string | null | undefined): CurrentCategory | null =>
    id === ABSENT.id ? ABSENT : (offered.find((category) => category.id === id) ?? null);
  const record = useCallback(
    (placement: CategoryPlacement, selection: readonly unknown[]) =>
      setEmitted((past) => ({ ...past, [placement]: JSON.stringify(selection) })),
    [],
  );
  const choose = useCallback(
    (rows: readonly Row[], categoryId: string) =>
      setRowChoices(
        (past) => new Map([...past, ...rows.map((row) => [row.id, categoryId] as const)]),
      ),
    [],
  );
  const rows = ROWS.map((row): Row => ({ ...row, category: currentOf(rowChoices.get(row.id)) }));

  const columns = useMemo<ColumnDef<Row, unknown>[]>(
    () => [
      {
        id: "description",
        accessorKey: "description",
        header: "Description",
        meta: { label: "Description", minWidth: 140, defaultWidth: 180, canHide: false },
      },
      {
        id: "category",
        header: "Category",
        meta: {
          label: "Category",
          interactive: true,
          minWidth: 180,
          defaultWidth: 260,
          canHide: false,
        },
        cell: ({ row }) => (
          <CategoryPicker
            placement="cell"
            current={row.original.category}
            onSelect={(...selection) => {
              record("cell", selection);
              choose([row.original], selection[0]);
            }}
          />
        ),
      },
    ],
    [choose, record],
  );

  return (
    <section
      aria-labelledby="gallery-category-picker-heading"
      data-slot="category-picker-demo"
      className="space-y-4"
    >
      <h2 id="gallery-category-picker-heading" className="text-base font-medium">
        Category picker
      </h2>
      <div className="grid gap-4 md:grid-cols-2">
        <div className="space-y-3 rounded-md border border-border bg-card p-4">
          <p className="text-xs text-muted-foreground">
            In a sheet field, a bulk bar and a table cell. Select a row to show the bulk bar.
          </p>
          <Button type="button" variant="outline" onClick={() => setIsSheetOpen(true)}>
            Open the sheet with a picker
          </Button>
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
            {(["sheet", "bulk", "cell"] as const).map((placement) => (
              <div key={placement} className="contents">
                <dt className="text-muted-foreground">Emitted in the {placement}</dt>
                <dd data-testid={`picker-emitted-${placement}`} className="font-mono wrap-anywhere">
                  {emitted[placement]}
                </dd>
              </div>
            ))}
            <dt className="text-muted-foreground">Opened row</dt>
            <dd data-testid="picker-opened-row" className="font-mono wrap-anywhere">
              {openedRowId ?? "none"}
            </dd>
          </dl>
        </div>
        <div data-testid="categories-none-yet" className="space-y-2">
          <CategoriesNoneYet onCreate={() => setCreatePresses((count) => count + 1)} />
          <p className="text-xs text-muted-foreground">
            The empty Category editor. Create pressed: {createPresses}
          </p>
        </div>
      </div>
      <DataTable
        tableId="category-picker-demo"
        ariaLabel="Category picker in table cells"
        data={rows}
        columns={columns}
        getRowId={(row) => row.id}
        initialSettings={DEMO_SETTINGS}
        defaults={DEMO_DEFAULTS}
        viewportHeightPx={180}
        onRowClick={(row) => setOpenedRowId(row.id)}
        emptyNoneYet={{ title: "No rows", action: <span /> }}
        emptyNoMatch={{ title: "No rows", action: <span /> }}
        bulkActions={[
          {
            id: "category",
            render: (selected) => (
              <CategoryPicker
                placement="bulk"
                current={null}
                onSelect={(...selection) => {
                  record("bulk", selection);
                  choose(selected, selection[0]);
                }}
              />
            ),
          },
        ]}
      />
      <Sheet side="right" open={isSheetOpen} onOpenChange={setIsSheetOpen}>
        <SheetContent>
          <SheetHeader>
            <SheetTitle>Category picker in a sheet</SheetTitle>
            <SheetDescription>The picker gives the Category id and nothing else.</SheetDescription>
          </SheetHeader>
          <div className="px-6">
            <CategoryPicker
              placement="sheet"
              current={currentOf(sheetChoice)}
              onSelect={(...selection) => {
                record("sheet", selection);
                setSheetChoice(selection[0]);
              }}
            />
          </div>
        </SheetContent>
      </Sheet>
    </section>
  );
}
