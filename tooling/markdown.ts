export type Section = { offset: number; lines: string[] };
export type Row = { cells: string[]; text: string; index: number };
export type Table = { header: string[]; rows: Row[] };

export function sectionAt(text: string, heading: RegExp, where: string): Section {
  const lines = outsideFences(text).split("\n");
  const starts = lines.flatMap((line, index) => (heading.test(line) ? [index] : []));
  const [start] = starts;
  if (start === undefined || starts.length !== 1) {
    throw new Error(`${where}: expected one heading matching ${heading}, found ${starts.length}`);
  }
  const level = /^#+/.exec(lines[start] ?? "")?.[0].length ?? 0;
  const below = lines.slice(start + 1);
  const end = below.findIndex((line) => {
    const hashes = /^(#+) /.exec(line)?.[1];
    return hashes !== undefined && hashes.length <= level;
  });
  return { offset: start + 1, lines: end === -1 ? below : below.slice(0, end) };
}

export function section(text: string, heading: RegExp, where: string): string[] {
  return sectionAt(text, heading, where).lines;
}

export function rowCells(line: string): string[] | null {
  const trimmed = line.trim();
  if (!trimmed.startsWith("|") || !trimmed.endsWith("|") || trimmed.length < 2) return null;
  return trimmed
    .slice(1, -1)
    .split(/(?<!\\)\|/)
    .map((cell) => cell.trim());
}

function isRule(line: string): boolean {
  return rowCells(line)?.every((cell) => /^:?-+:?$/.test(cell)) === true;
}

export function findTable(sourceLines: string[], columns: readonly string[], where: string): Table {
  const lines = outsideFences(sourceLines.join("\n")).split("\n");
  const at = lines.findIndex((line) => {
    const header = rowCells(line);
    return header !== null && columns.every((column) => header.includes(column));
  });
  const header = at === -1 ? null : rowCells(lines[at] ?? "");
  if (header === null)
    throw new Error(`${where}: no table with the columns ${columns.join(" | ")}`);
  if (!isRule(lines[at + 1] ?? "")) {
    throw new Error(`${where}: the table's header is not followed by a |---| line`);
  }
  const rows: Row[] = [];
  let end = at + 2;
  for (; end < lines.length; end += 1) {
    const line = lines[end] ?? "";
    if (line.trim() === "") break;
    const cells = rowCells(line);
    if (cells === null) throw new Error(`${where}: a line inside the table is not a row: ${line}`);
    if (cells.length !== header.length) {
      throw new Error(
        `${where}: a row has ${cells.length} cells and the header has ${header.length}: ${line}`,
      );
    }
    rows.push({ cells, text: line, index: end });
  }
  const piped = (index: number) => (lines[index] ?? "").trim().startsWith("|");
  for (let index = end; index < lines.length; index += 1) {
    if (!piped(index)) continue;
    if (!isRule(lines[index + 1] ?? "")) {
      throw new Error(
        `${where}: a row below the table's end belongs to no table: ${lines[index] ?? ""}`,
      );
    }
    while (piped(index + 1)) index += 1;
  }
  return { header, rows };
}

export function cell(
  table: Table,
  row: { cells: string[] },
  column: string,
  where: string,
): string {
  const value = row.cells[table.header.indexOf(column)];
  if (value === undefined) throw new Error(`${where}: no column ${column}`);
  return value;
}

function outsideFences(text: string): string {
  let fence: string | null = null;
  return text
    .split("\n")
    .map((line) => {
      if (fence !== null) {
        const closing = /^\s*(`{3,}|~{3,})\s*$/.exec(line)?.[1];
        if (closing !== undefined && closing[0] === fence[0] && closing.length >= fence.length) {
          fence = null;
        }
        return " ".repeat(line.length);
      }
      const marker = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
      if (marker !== undefined) {
        fence = marker;
        return " ".repeat(line.length);
      }
      return line;
    })
    .join("\n");
}

export function prose(text: string): string {
  return outsideFences(text)
    .split("\n")
    .map((line) =>
      line.replace(/(`+)(?!`)[\s\S]*?(?<!`)\1(?!`)/g, (span) => " ".repeat(span.length)),
    )
    .join("\n");
}
