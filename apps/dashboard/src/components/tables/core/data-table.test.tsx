import { describe, expect, test } from "bun:test";

import { enGB, selectClientMessages } from "@sumdoor/i18n";
import type { ColumnDef, RowSelectionState } from "@tanstack/react-table";
import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";

import { sanitizeTableSettings, type TableColumnDefaults } from "../../../lib/table-settings";
import { DataTable } from "./data-table";

type Item = { readonly id: string; readonly name: string };

const ITEMS: readonly Item[] = [
  { id: "r1", name: "Alpha" },
  { id: "r2", name: "Beta" },
];

const COLUMNS: readonly ColumnDef<Item, unknown>[] = [
  { id: "name", header: "Name", cell: ({ row }) => row.original.name },
];

const DEFAULTS: TableColumnDefaults = {
  order: ["select", "name"],
  stickyIds: new Set(["select"]),
  minWidths: { select: 44, name: 120 },
  defaultWidths: { select: 44, name: 240 },
};

const SETTINGS = sanitizeTableSettings(undefined, DEFAULTS);
const EMPTY = { title: "Empty", action: <></> };

function renderTable(options: {
  readonly rowSelection?: RowSelectionState;
  readonly onRowSelectionChange?: () => void;
  readonly selectionDisabled?: boolean;
}) {
  return renderToStaticMarkup(
    <NextIntlClientProvider locale="en-GB" timeZone="UTC" messages={selectClientMessages(enGB)}>
      <DataTable
        tableId="data-table-unit"
        ariaLabel="Sample rows"
        data={ITEMS}
        columns={COLUMNS}
        getRowId={(row) => row.id}
        initialSettings={SETTINGS}
        defaults={DEFAULTS}
        emptyNoneYet={EMPTY}
        emptyNoMatch={EMPTY}
        enableRowSelection
        rowSelection={options.rowSelection}
        onRowSelectionChange={options.onRowSelectionChange}
        selectionDisabled={options.selectionDisabled}
        bulkActions={[
          {
            id: "probe",
            render: (rows) => (
              <span data-probe-ids={rows.map((row) => row.id).join(",")}>{rows.length}</span>
            ),
          },
        ]}
      />
    </NextIntlClientProvider>,
  );
}

describe("DataTable controlled selection and selectionDisabled", () => {
  test("renders controlled rowSelection in rows and w-max bulk bar and hides bulk bar when empty", () => {
    const selectedHtml = renderTable({
      rowSelection: { r2: true },
      onRowSelectionChange: () => {},
    });
    expect(selectedHtml).toContain('data-slot="table-bulk-bar"');
    expect(selectedHtml).toContain("w-max");
    expect(selectedHtml).toContain('data-probe-ids="r2"');
    expect(selectedHtml).toContain("1 row selected");
    expect(selectedHtml).toMatch(/data-row-id="r2"[^>]*data-state="selected"/);
    expect(selectedHtml).not.toMatch(/data-row-id="r1"[^>]*data-state="selected"/);

    const emptyHtml = renderTable({
      rowSelection: {},
      onRowSelectionChange: () => {},
    });
    expect(emptyHtml).not.toContain('data-slot="table-bulk-bar"');
    expect(emptyHtml).not.toContain('data-state="selected"');
  });

  test("disables select-all and row checkboxes and hides the bulk bar when selectionDisabled is true", () => {
    const html = renderTable({
      rowSelection: { r1: true },
      onRowSelectionChange: () => {},
      selectionDisabled: true,
    });
    const checkboxes = [...html.matchAll(/<button[^>]*role="checkbox"[^>]*>/g)].map((m) => m[0]);
    expect(checkboxes).toHaveLength(3);
    for (const checkbox of checkboxes) {
      expect(checkbox).toContain("disabled");
    }
    expect(html).not.toContain('data-slot="table-bulk-bar"');
  });
});
