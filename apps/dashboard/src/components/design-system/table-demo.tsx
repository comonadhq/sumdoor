"use client";

import { SOURCE_LOCALE } from "@sumdoor/i18n/locales";
import owner from "@sumdoor/supabase/seed/owner-market.json" with { type: "json" };
import { Amount } from "@sumdoor/ui/components/amount";
import { Button } from "@sumdoor/ui/components/button";
import { Input } from "@sumdoor/ui/components/input";
import { StatusChip } from "@sumdoor/ui/components/status-chip";
import type { ColumnDef } from "@tanstack/react-table";
import { useMemo, useState } from "react";

import { AMOUNT_COLUMN_MIN_WIDTH_PX, type TableColumnSettings } from "../../lib/table-settings";
import { DataTable } from "../tables/core";
import { DEMO_ROW_COUNT, DEMO_TABLE_DEFAULTS, DESIGN_SYSTEM_TABLE_ID } from "./table-demo-config";

interface SyntheticRow {
  readonly id: string;
  readonly date: string;
  readonly description: string;
  readonly account: string;
  readonly category: string;
  readonly status: "posted" | "pending" | "needs_review";
  readonly amountMinor: number;
  readonly currency: { readonly code: string; readonly exponent: number };
  readonly notes: string;
}

const MERCHANTS = [
  "Octopus Energy",
  "Transport for London",
  "Sainsbury's",
  "Waitrose",
  "Monzo Salary",
  "National Rail",
  "Pret A Manger",
  "Thames Water",
] as const;

const ACCOUNTS = ["Monzo Current", "Barclays Reserve", "Wise EUR", "Amex Everyday"] as const;
const CATEGORIES = ["Utilities", "Transport", "Groceries", "Income", "Dining", "Bills"] as const;
const CURRENCIES = [
  owner.currency,
  { code: "EUR", exponent: 2 },
  { code: "USD", exponent: 2 },
] as const;

function buildSyntheticRows(count: number): SyntheticRow[] {
  const rows: SyntheticRow[] = [];
  const startUtc = Date.UTC(2026, 9, 1);
  for (let i = 0; i < count; i += 1) {
    const dayOffset = Math.floor(i / 28);
    const date = new Date(startUtc - dayOffset * 86_400_000).toISOString().slice(0, 10);
    const merchant = MERCHANTS[i % MERCHANTS.length] ?? MERCHANTS[0];
    const account = ACCOUNTS[i % ACCOUNTS.length] ?? ACCOUNTS[0];
    const category = CATEGORIES[i % CATEGORIES.length] ?? CATEGORIES[0];
    const currency = CURRENCIES[i % CURRENCIES.length] ?? CURRENCIES[0];
    const isInflow = i % 11 === 0;
    const magnitude = ((i * 7919) % 45_000) + 150;
    const status: SyntheticRow["status"] =
      i % 17 === 0 ? "needs_review" : i % 7 === 0 ? "pending" : "posted";
    rows.push({
      id: `row-${String(i + 1).padStart(5, "0")}`,
      date,
      description: `${merchant} #${i + 1}`,
      account,
      category,
      status,
      amountMinor: isInflow ? magnitude * 5 : -magnitude,
      currency,
      notes: `Synthetic ledger fixture ${i + 1} for virtualisation and horizontal scroll`,
    });
  }
  return rows;
}

const SYNTHETIC_ROWS: readonly SyntheticRow[] = buildSyntheticRows(DEMO_ROW_COUNT);

const signedAmount = ({ amount, sign }: { amount: string; sign: "minus" | "plus" | "unsigned" }) =>
  sign === "minus" ? `minus ${amount}` : sign === "plus" ? `plus ${amount}` : amount;

export function TableDemo({ initialSettings }: { readonly initialSettings: TableColumnSettings }) {
  const [mode, setMode] = useState<"ready" | "loading" | "none_yet">("ready");
  const [filterText, setFilterText] = useState("");
  const [openedRowId, setOpenedRowId] = useState<string | null>(null);
  const [bulkMessage, setBulkMessage] = useState<string | null>(null);

  const filteredRows = useMemo(() => {
    if (mode === "none_yet") return [];
    const trimmed = filterText.trim().toLowerCase();
    if (trimmed === "") return SYNTHETIC_ROWS;
    return SYNTHETIC_ROWS.filter(
      (row) =>
        row.description.toLowerCase().includes(trimmed) ||
        row.account.toLowerCase().includes(trimmed) ||
        row.category.toLowerCase().includes(trimmed),
    );
  }, [filterText, mode]);

  const columns = useMemo<ColumnDef<SyntheticRow, unknown>[]>(
    () => [
      {
        id: "date",
        accessorKey: "date",
        header: "Date",
        meta: {
          sticky: true,
          canHide: false,
          label: "Date",
          minWidth: DEMO_TABLE_DEFAULTS.minWidths.date,
          defaultWidth: DEMO_TABLE_DEFAULTS.defaultWidths.date,
        },
        cell: ({ row }) => (
          <span className="font-mono text-xs tabular-nums text-muted-foreground">
            {row.original.date}
          </span>
        ),
      },
      {
        id: "description",
        accessorKey: "description",
        header: "Description",
        meta: {
          sticky: true,
          rowTrigger: true,
          canHide: false,
          label: "Description",
          minWidth: DEMO_TABLE_DEFAULTS.minWidths.description,
          defaultWidth: DEMO_TABLE_DEFAULTS.defaultWidths.description,
        },
        cell: ({ row }) => <span className="font-medium">{row.original.description}</span>,
      },
      {
        id: "account",
        accessorKey: "account",
        header: "Account",
        meta: {
          label: "Account",
          minWidth: DEMO_TABLE_DEFAULTS.minWidths.account,
          defaultWidth: DEMO_TABLE_DEFAULTS.defaultWidths.account,
        },
      },
      {
        id: "category",
        accessorKey: "category",
        header: "Category",
        meta: {
          label: "Category",
          minWidth: DEMO_TABLE_DEFAULTS.minWidths.category,
          defaultWidth: DEMO_TABLE_DEFAULTS.defaultWidths.category,
        },
      },
      {
        id: "status",
        accessorKey: "status",
        header: "Status",
        meta: {
          label: "Status",
          minWidth: DEMO_TABLE_DEFAULTS.minWidths.status,
          defaultWidth: DEMO_TABLE_DEFAULTS.defaultWidths.status,
        },
        cell: ({ row }) => {
          switch (row.original.status) {
            case "posted":
              return <StatusChip word="Posted" variant="positive" tone="quiet" />;
            case "pending":
              return (
                <span className="-mx-2 inline-flex">
                  <StatusChip word="Updating" variant="info" />
                </span>
              );
            case "needs_review":
              return (
                <span className="-mx-2 inline-flex">
                  <StatusChip word="Needs review" variant="warning" />
                </span>
              );
          }
        },
      },
      {
        id: "amount",
        accessorKey: "amountMinor",
        header: "Amount",
        meta: {
          numeric: true,
          label: "Amount",
          minWidth: AMOUNT_COLUMN_MIN_WIDTH_PX,
          defaultWidth: AMOUNT_COLUMN_MIN_WIDTH_PX,
        },
        cell: ({ row }) => (
          <Amount
            amountMinor={row.original.amountMinor}
            currency={row.original.currency}
            locale={SOURCE_LOCALE}
            signedLabel={signedAmount}
          />
        ),
      },
      {
        id: "notes",
        accessorKey: "notes",
        header: "Notes",
        meta: {
          label: "Notes",
          minWidth: DEMO_TABLE_DEFAULTS.minWidths.notes,
          defaultWidth: DEMO_TABLE_DEFAULTS.defaultWidths.notes,
        },
        cell: ({ row }) => (
          <span className="text-xs text-muted-foreground">{row.original.notes}</span>
        ),
      },
      {
        id: "actions",
        header: "Actions",
        enableHiding: false,
        enableResizing: false,
        meta: {
          interactive: true,
          canHide: false,
          label: "Actions",
          minWidth: DEMO_TABLE_DEFAULTS.minWidths.actions,
          defaultWidth: DEMO_TABLE_DEFAULTS.defaultWidths.actions,
        },
        cell: ({ row }) => (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => setBulkMessage(`Action button clicked for ${row.original.id}`)}
          >
            Inspect
          </Button>
        ),
      },
    ],
    [],
  );

  return (
    <section aria-labelledby="gallery-table-heading" className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 id="gallery-table-heading" className="text-base font-medium">
            Tables kit ({DEMO_ROW_COUNT.toLocaleString(SOURCE_LOCALE)} virtualised rows)
          </h2>
          <p className="text-xs text-muted-foreground">
            Square 45px virtual rows, sticky leading columns, column resize and drag reorder, and
            cookie-persisted layout on first paint.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Input
            type="search"
            value={filterText}
            onChange={(event) => setFilterText(event.target.value)}
            placeholder="Filter 10,000 rows..."
            aria-label="Filter demo table rows"
            className="w-52"
          />
          <Button
            type="button"
            variant={mode === "ready" ? "default" : "outline"}
            size="sm"
            onClick={() => setMode("ready")}
          >
            Ready
          </Button>
          <Button
            type="button"
            variant={mode === "loading" ? "default" : "outline"}
            size="sm"
            onClick={() => setMode("loading")}
          >
            Loading
          </Button>
          <Button
            type="button"
            variant={mode === "none_yet" ? "default" : "outline"}
            size="sm"
            onClick={() => setMode("none_yet")}
          >
            Empty
          </Button>
        </div>
      </div>

      {openedRowId !== null ? (
        <div
          data-slot="demo-row-sheet"
          className="flex items-center justify-between rounded-md border border-border bg-card px-4 py-2 text-sm"
        >
          <span>Opened row sheet: {openedRowId}</span>
          <Button type="button" variant="ghost" size="sm" onClick={() => setOpenedRowId(null)}>
            Dismiss
          </Button>
        </div>
      ) : null}

      {bulkMessage !== null ? (
        <div
          data-slot="demo-bulk-status"
          className="flex items-center justify-between rounded-md border border-border bg-muted px-4 py-2 text-xs text-muted-foreground"
        >
          <span>{bulkMessage}</span>
          <Button type="button" variant="ghost" size="sm" onClick={() => setBulkMessage(null)}>
            Dismiss
          </Button>
        </div>
      ) : null}

      <DataTable
        tableId={DESIGN_SYSTEM_TABLE_ID}
        ariaLabel="Design system virtualised transactions table"
        data={filteredRows}
        columns={columns}
        getRowId={(row) => row.id}
        initialSettings={initialSettings}
        defaults={DEMO_TABLE_DEFAULTS}
        loading={mode === "loading"}
        hasActiveFilters={filterText.trim() !== ""}
        onRowClick={(row) => setOpenedRowId(row.id)}
        emptyNoneYet={{
          title: "No rows yet",
          body: "Switch back to Ready to inspect all 10,000 virtualised rows.",
          action: (
            <Button type="button" variant="outline" onClick={() => setMode("ready")}>
              Show rows
            </Button>
          ),
        }}
        emptyNoMatch={{
          title: "Nothing matches these filters",
          action: (
            <Button type="button" variant="outline" onClick={() => setFilterText("")}>
              Clear filters
            </Button>
          ),
        }}
        bulkActions={[
          {
            id: "tag",
            label: "Mark reviewed",
            onAction: (selected) => setBulkMessage(`Marked ${selected.length} rows reviewed`),
          },
        ]}
      />
    </section>
  );
}
