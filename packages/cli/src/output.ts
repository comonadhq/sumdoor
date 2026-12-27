import { formatBanner } from "./brand";

export type OutputMode = "json" | "table" | "agent";

export type OutputFlags = Readonly<{
  readonly json?: boolean;
  readonly table?: boolean;
  readonly agent?: boolean;
}>;

/** Resolves the effective CLI output mode (`--json` defaults when stdout is piped, ADR 0006 D8). */
export function resolveOutputMode(flags: OutputFlags, isTTY: boolean | undefined): OutputMode {
  if (flags.agent === true) return "agent";
  if (flags.json === true) return "json";
  if (flags.table === true) return "table";
  return isTTY === true ? "table" : "json";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const STATE_WITHOUT_DATA: ReadonlySet<unknown> = new Set(["not_available", "not_enabled", "empty"]);

function shownValue(value: unknown): unknown {
  if (!isRecord(value)) return value;
  if (value.state === "ready" && Object.hasOwn(value, "data")) return shownValue(value.data);
  return STATE_WITHOUT_DATA.has(value.state) ? value.state : value;
}

const TERMINAL_CONTROL = /[\p{Cc}\u202a-\u202e\u2066-\u2069]/gu;

/** Replaces each control and bidirectional override character, so that no text can steer the terminal. */
export const printable = (text: string) => text.replace(TERMINAL_CONTROL, "\ufffd");

const LINE_BREAK = /\r\n|\r|\n/;

export const printableIndentedLines = (text: string) =>
  text.split(LINE_BREAK).map(printable).join("\n  ");

function stringifyCell(cell: unknown): string {
  const value = shownValue(cell);
  if (value === null || value === undefined) return "—";
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return printable(String(value));
  }
  return printable(JSON.stringify(value) ?? "—");
}

function flattenEntries(record: Record<string, unknown>, prefix = ""): Array<[string, string]> {
  const rows: Array<[string, string]> = [];
  for (const [key, field] of Object.entries(record)) {
    const value = shownValue(field);
    const label = printable(prefix === "" ? key : `${prefix}.${key}`);
    if (isRecord(value)) {
      rows.push(...flattenEntries(value, label));
    } else {
      rows.push([label, stringifyCell(value)]);
    }
  }
  return rows;
}

function formatTableRows(headers: readonly string[], rows: readonly (readonly string[])[]): string {
  const widths = headers.map((header, idx) =>
    Math.max(header.length, ...rows.map((row) => (row[idx] ?? "").length)),
  );
  const padRow = (cells: readonly string[]) =>
    cells.map((cell, idx) => cell.padEnd(widths[idx] ?? 0)).join("  ");
  const separator = widths.map((width) => "-".repeat(width)).join("  ");
  return [padRow(headers), separator, ...rows.map(padRow)].join("\n");
}

function renderAsTable(data: unknown): string {
  if (Array.isArray(data)) {
    if (data.length === 0) return "(empty)\n";
    const first = data[0];
    if (isRecord(first)) {
      const headers = Object.keys(first);
      const rows = data.map((item) => {
        const rec = isRecord(item) ? item : {};
        return headers.map((key) => stringifyCell(Object.hasOwn(rec, key) ? rec[key] : undefined));
      });
      return `${formatTableRows(headers.map(printable), rows)}\n`;
    }
    return `${formatTableRows(
      ["value"],
      data.map((item) => [stringifyCell(item)]),
    )}\n`;
  }
  if (isRecord(data)) {
    const entries = flattenEntries(data);
    if (entries.length === 0) return "(empty)\n";
    return `${formatTableRows(["field", "value"], entries)}\n`;
  }
  return `${stringifyCell(data)}\n`;
}

/** Formats command output for `--json`, `--agent`, or `--table` according to TTY banner rules. */
export function formatOutput(data: unknown, mode: OutputMode, isTTY: boolean | undefined): string {
  switch (mode) {
    case "json":
    case "agent":
      return `${JSON.stringify(data, null, 2)}\n`;
    case "table": {
      const banner = formatBanner({ json: false, isTTY });
      return `${banner}${renderAsTable(shownValue(data))}`;
    }
    default: {
      const exhaustive: never = mode;
      return exhaustive;
    }
  }
}
