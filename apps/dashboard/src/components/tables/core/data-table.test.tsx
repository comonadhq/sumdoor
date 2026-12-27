import { describe, expect, mock, test } from "bun:test";

import { enGB, selectClientMessages } from "@sumdoor/i18n";
import {
  functionalUpdate,
  type RowSelectionState,
  type Table,
  type Updater,
} from "@tanstack/react-table";
import { NextIntlClientProvider } from "next-intl";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";

import { sanitizeTableSettings, type TableColumnDefaults } from "../../../lib/table-settings";
import { createMountedRoot, createTestDom, DomEvent, type DomNode } from "../../../test/dom";
import { DataTable, type DataTableProps } from "./data-table";

type Row = { readonly id: string };
type SelectionProps = Pick<
  DataTableProps<Row>,
  | "rowSelection"
  | "onRowSelectionChange"
  | "enableRowSelection"
  | "selectionDisabled"
  | "bulkActions"
> & { data?: readonly Row[] };

const defaults: TableColumnDefaults = {
  order: ["select", "id"],
  stickyIds: new Set(["select"]),
  minWidths: {},
  defaultWidths: {},
};
const settings = sanitizeTableSettings(undefined, defaults);
const empty = { title: enGB.categories.empty.noneYet, action: <></> };

function tableElement(props: SelectionProps, capture: (table: Table<Row>) => void) {
  return (
    <NextIntlClientProvider locale="en-GB" timeZone="UTC" messages={selectClientMessages(enGB)}>
      <DataTable<Row>
        tableId="selection"
        ariaLabel={enGB.categories.editor.heading}
        data={[{ id: "a" }, { id: "b" }]}
        columns={[
          {
            accessorKey: "id",
            header: (context) => {
              capture(context.table);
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
    </NextIntlClientProvider>
  );
}

function renderTable(props: SelectionProps = {}) {
  let table: Table<Row> | undefined;
  const html = renderToStaticMarkup(
    tableElement(props, (current) => {
      table = current;
    }),
  );
  if (!table) throw new Error("Missing column header");
  const checkboxes = [...html.matchAll(/<button[^>]*role="checkbox"[^>]*>/g)].map(([tag]) => ({
    disabled: tag.includes(' disabled=""'),
    checked: tag.match(/aria-checked="([^"]+)"/)?.[1],
  }));
  const bar = html.match(/<section[^>]*data-slot="table-bulk-bar"[^>]*>.*?<\/section>/s)?.[0];
  return { html, table, checkboxes, bar };
}

async function withMountedTable(
  run: (
    render: (props?: SelectionProps) => Promise<Table<Row>>,
    container: DomNode,
  ) => Promise<void>,
) {
  const dom = createTestDom();
  try {
    const container = dom.doc.createElement("div");
    const root = createMountedRoot(createRoot, container);
    async function render(props: SelectionProps = {}) {
      let table: Table<Row> | undefined;
      await act(async () => {
        root.render(
          tableElement(props, (current) => {
            table = current;
          }),
        );
      });
      if (!table) throw new Error("Missing column header");
      return table;
    }
    try {
      await run(render, container);
    } finally {
      await act(async () => root.unmount());
    }
  } finally {
    dom.restore();
  }
}

describe("DataTable row selection", () => {
  test.each([
    [{ a: false, b: true }, "mixed", { b: true }],
    [{ a: true, z: true }, "mixed", { a: true }],
    [{ a: false }, "false", {}],
    [{ z: true }, "false", {}],
    [{ a: true, b: true, y: false, z: true }, "true", { a: true, b: true }],
  ] as const)(
    "counts only selected rows in the current data for %j",
    (rowSelection, checked, visible) => {
      const { checkboxes, table } = renderTable({ rowSelection });
      expect(checkboxes[0]?.checked).toBe(checked);
      expect(table.getState().rowSelection).toEqual(visible);
    },
  );

  test("hides an uncontrolled selection when filters remove the selected row", async () => {
    await withMountedTable(async (render, container) => {
      const table = await render();
      const header = () =>
        container.querySelector('[role="checkbox"]')?.getAttribute("aria-checked");
      await act(async () => table.getRow("a").toggleSelected(true));
      expect(header()).toBe("mixed");
      await render({ data: [{ id: "b" }, { id: "c" }] });
      expect(header()).toBe("false");
      expect(container.querySelector('[data-slot="table-bulk-bar"]')).toBeNull();
      await render();
      expect(header()).toBe("mixed");
      expect(table.getRow("a").getIsSelected()).toBe(true);
    });
  });

  test("forwards row and select-all updaters and replacement objects without filtering caller state", () => {
    const rowSelection = { a: false, b: true, z: true };
    const updates: Updater<RowSelectionState>[] = [];
    const { table } = renderTable({
      rowSelection,
      onRowSelectionChange: (update) => updates.push(update),
    });
    table.getRow("b").toggleSelected(false);
    table.toggleAllRowsSelected(true);
    table.toggleAllRowsSelected(false);
    const replacement = { b: false, z: true };
    table.setRowSelection(replacement);
    expect(updates).toHaveLength(4);
    expect(updates[3]).toBe(replacement);
    const selections = updates.slice(0, 3).map((update) => {
      expect(typeof update).toBe("function");
      return functionalUpdate(update, rowSelection);
    });
    expect(selections).toEqual([{ a: false, z: true }, { a: true, b: true, z: true }, { z: true }]);
  });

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

  test("clearing a controlled selection sends an empty object and waits for the owner", async () => {
    await withMountedTable(async (render, container) => {
      const onRowSelectionChange = mock();
      const table = await render({ rowSelection: { a: true, z: true }, onRowSelectionChange });
      const clear = container.querySelector('[data-testid="table-bulk-clear"]');
      if (!clear) throw new Error("Missing clear button");
      await act(async () => {
        clear.dispatchEvent(new DomEvent("click", { bubbles: true, cancelable: true }));
      });
      expect(onRowSelectionChange).toHaveBeenCalledTimes(1);
      expect(onRowSelectionChange).toHaveBeenCalledWith({});
      expect(table.getRow("a").getIsSelected()).toBe(true);
      await render({ rowSelection: {}, onRowSelectionChange });
      expect(container.querySelector('[data-slot="table-bulk-bar"]')).toBeNull();
    });
  });

  test("a selection without a change handler is read-only", async () => {
    await withMountedTable(async (render) => {
      const table = await render({ rowSelection: { a: true } });
      await act(async () => table.getRow("b").toggleSelected(true));
      expect(table.getState().rowSelection).toEqual({ a: true });
      await act(async () => table.resetRowSelection());
      expect(table.getState().rowSelection).toEqual({ a: true });
    });
  });

  test("a change handler alone observes changes to the table's own selection", async () => {
    await withMountedTable(async (render, container) => {
      const selections: RowSelectionState[] = [];
      const table = await render({
        onRowSelectionChange: (update) => {
          selections.push(functionalUpdate(update, selections.at(-1) ?? {}));
        },
      });
      await act(async () => table.getRow("b").toggleSelected(true));
      expect(table.getState().rowSelection).toEqual({ b: true });
      expect(container.querySelector('[data-slot="table-bulk-bar"]')).not.toBeNull();
      await act(async () => table.resetRowSelection());
      expect(table.getState().rowSelection).toEqual({});
      expect(container.querySelector('[data-slot="table-bulk-bar"]')).toBeNull();
      expect(selections).toEqual([{ b: true }, {}]);
    });
  });

  test.each(["controlled", "uncontrolled"])(
    "hides selection while disabled and restores it in %s mode",
    async (mode) => {
      await withMountedTable(async (render, container) => {
        const onRowSelectionChange = mock();
        const props =
          mode === "controlled" ? { rowSelection: { a: true }, onRowSelectionChange } : {};
        const table = await render({ ...props, selectionDisabled: false });
        if (mode === "uncontrolled") {
          await act(async () => table.getRow("a").toggleSelected(true));
        }
        const rowState = () =>
          container.querySelector('[data-row-id="a"]')?.getAttribute("data-state");
        const bar = () => container.querySelector('[data-slot="table-bulk-bar"]');
        expect(rowState()).toBe("selected");
        expect(bar()).not.toBeNull();

        await render({ ...props, selectionDisabled: true });
        expect(table.getState().rowSelection).toEqual({});
        expect(rowState()).toBeNull();
        expect(bar()).toBeNull();
        await act(async () => table.resetRowSelection());
        if (mode === "controlled") expect(onRowSelectionChange).not.toHaveBeenCalled();

        await render({ ...props, selectionDisabled: false });
        expect(table.getRow("a").getCanSelect()).toBe(true);
        expect(table.getState().rowSelection).toEqual({ a: true });
        expect(rowState()).toBe("selected");
        expect(bar()).not.toBeNull();
      });
    },
  );

  test("ignores the supplied selection and reset when row selection is off", () => {
    const onRowSelectionChange = mock();
    const { table, checkboxes, html, bar } = renderTable({
      enableRowSelection: false,
      rowSelection: { a: true },
      onRowSelectionChange,
    });
    expect(checkboxes).toHaveLength(0);
    expect(table.getRow("a").getCanSelect()).toBe(false);
    table.resetRowSelection();
    expect({
      selection: table.getState().rowSelection,
      allSelected: table.getIsAllRowsSelected(),
      selectedRow: html.includes('data-state="selected"'),
      bulkBar: bar !== undefined,
      changes: onRowSelectionChange.mock.calls,
    }).toEqual({
      selection: {},
      allSelected: false,
      selectedRow: false,
      bulkBar: false,
      changes: [],
    });
    table.getRow("b").toggleSelected(true);
    table.toggleAllRowsSelected(true);
    expect(onRowSelectionChange).not.toHaveBeenCalled();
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
    table.resetRowSelection();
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
