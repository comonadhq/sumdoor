import { describe, expect, mock, test } from "bun:test";

import { enGB, selectClientMessages } from "@sumdoor/i18n";
import { functionalUpdate, type RowSelectionState, type Table } from "@tanstack/react-table";
import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";

import { sanitizeTableSettings, type TableColumnDefaults } from "../../../lib/table-settings";
import { DataTable, type DataTableProps } from "./data-table";

type Row = { readonly id: string };
type SelectionProps = Pick<
  DataTableProps<Row>,
  "rowSelection" | "onRowSelectionChange" | "selectionDisabled" | "bulkActions"
>;

const defaults: TableColumnDefaults = {
  order: ["select", "id"],
  stickyIds: new Set(["select"]),
  minWidths: {},
  defaultWidths: {},
};
const settings = sanitizeTableSettings(undefined, defaults);
const empty = { title: enGB.categories.empty.noneYet, action: <></> };

function renderTable(props: SelectionProps = {}) {
  let table: Table<Row> | undefined;
  const html = renderToStaticMarkup(
    <NextIntlClientProvider locale="en-GB" timeZone="UTC" messages={selectClientMessages(enGB)}>
      <DataTable<Row>
        tableId="selection"
        ariaLabel={enGB.categories.editor.heading}
        data={[{ id: "a" }, { id: "b" }]}
        columns={[
          {
            accessorKey: "id",
            header: (context) => {
              table = context.table;
              return enGB.categories.editor.columnCategory;
            },
          },
        ]}
        getRowId={(row) => row.id}
        initialSettings={settings}
        defaults={defaults}
        emptyNoneYet={empty}
        emptyNoMatch={empty}
        {...props}
      />
    </NextIntlClientProvider>,
  );
  if (!table) throw new Error("Missing column header");
  const checkboxes = [...html.matchAll(/<button[^>]*role="checkbox"[^>]*>/g)].map(([tag]) => ({
    disabled: tag.includes(' disabled=""'),
    checked: tag.match(/aria-checked="([^"]+)"/)?.[1],
  }));
  const bar = html.match(/<section[^>]*data-slot="table-bulk-bar"[^>]*>.*?<\/section>/s)?.[0];
  return { html, table, checkboxes, bar };
}

describe("DataTable row selection", () => {
  test("shows the controlled rows and sizes the floating bar to its contents", () => {
    const { html, bar } = renderTable({ rowSelection: { a: false, b: true } });
    const selected = [...html.matchAll(/data-row-id="([^"]+)"[^>]*data-state="selected"/g)];
    expect(selected.map((match) => match[1])).toEqual(["b"]);
    expect(bar).toBeDefined();
    expect(bar).toContain("w-max");
    expect(bar).toContain("max-w-[calc(100vw-2rem)]");
    expect(renderTable({ rowSelection: {} }).bar).toBeUndefined();
  });

  test("sends row and select-all changes to the owner and waits for its selection", () => {
    const updates: RowSelectionState[] = [];
    const rowSelection = { a: true };
    const { table } = renderTable({
      rowSelection,
      onRowSelectionChange: (update) => updates.push(functionalUpdate(update, rowSelection)),
    });
    table.getRow("b").toggleSelected(true);
    table.toggleAllRowsSelected(false);
    expect(updates).toEqual([{ a: true, b: true }, {}]);
    expect(table.getState().rowSelection).toEqual({ a: true });
  });

  test("disables all checkboxes and blocks selection changes while hiding a supplied selection", () => {
    const onRowSelectionChange = mock();
    const { table, checkboxes, html, bar } = renderTable({
      rowSelection: { a: true },
      onRowSelectionChange,
      selectionDisabled: true,
    });
    expect(checkboxes).toHaveLength(3);
    for (const checkbox of checkboxes) {
      expect(checkbox).toEqual({ disabled: true, checked: "false" });
    }
    expect(html.includes('data-state="selected"')).toBe(false);
    expect(bar).toBeUndefined();
    expect(table.getRow("b").getCanSelect()).toBe(false);
    table.getRow("b").toggleSelected(true);
    table.toggleAllRowsSelected(true);
    expect(onRowSelectionChange).not.toHaveBeenCalled();
  });

  test("starts unselected with enabled controls when the table owns selection", () => {
    const { table, checkboxes, bar } = renderTable();
    expect(checkboxes).toHaveLength(3);
    for (const checkbox of checkboxes) {
      expect(checkbox).toEqual({ disabled: false, checked: "false" });
    }
    expect(table.getRow("a").getCanSelect()).toBe(true);
    expect(bar).toBeUndefined();
  });

  test("renders a button and a custom action together for only the selected rows", () => {
    const label = enGB.categories.create.save;
    const { bar } = renderTable({
      rowSelection: { b: true },
      bulkActions: [
        { id: "save", label, onAction: mock() },
        { id: "ids", render: (rows) => <span data-ids={rows.map((row) => row.id).join(",")} /> },
      ],
    });
    expect(bar).toBeDefined();
    expect(bar).toContain(`>${label}</button>`);
    expect(bar).toContain('data-ids="b"');
    expect(bar).toContain('data-testid="table-bulk-clear"');
  });
});
