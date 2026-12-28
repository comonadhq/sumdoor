import {
  type BatchMapping,
  type Delimiter,
  delimiter,
  type Encoding,
  type TransactionPreset,
} from "./mapping";

const separators: Record<Delimiter, string> = { comma: ",", semicolon: ";", tab: "\t", pipe: "|" };
type Format = Pick<BatchMapping, "header_line" | "delimiter" | "encoding">;
export interface CsvRecord {
  line: number;
  cells: string[];
}
export interface CsvFile extends Format {
  kind: "file";
  header: string[];
  records: CsvRecord[];
  preset?: TransactionPreset;
}
type Refusal = { kind: "refused"; reason: "duplicate_headers" | "unreadable_file" | "empty_file" };

function detectEncoding(bytes: Uint8Array): Encoding {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return "utf-16le";
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return "utf-16be";
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return "utf-8";
  if (bytes[0] === 0 && bytes[1] !== 0) return "utf-16be";
  if (bytes[1] === 0 && bytes[0] !== 0) return "utf-16le";
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return "utf-8";
  } catch {
    return "windows-1252";
  }
}

function records(text: string, separator: string): CsvRecord[] | null {
  const result: CsvRecord[] = [];
  let cells: string[] = [];
  let line = 1;
  let start = 1;
  let field = "";
  let quoted = false;
  let closed = false;
  for (let i = 0; i < text.length; i++) {
    const char = text.charAt(i);
    const newline = char === "\r" || char === "\n";
    const crlf = char === "\r" && text[i + 1] === "\n";
    if (newline) {
      line++;
      if (crlf) i++;
    }
    if (quoted) {
      if (char !== '"') field += crlf ? "\r\n" : char;
      else if (text[i + 1] === '"') {
        field += '"';
        i++;
      } else {
        quoted = false;
        closed = true;
      }
    } else if (char === separator || newline) {
      cells.push(field);
      field = "";
      closed = false;
      if (newline) {
        result.push({ line: start, cells });
        cells = [];
        start = line;
      }
    } else if (closed) return null;
    else if (char === '"' && !field) quoted = true;
    else if (char === '"') return null;
    else field += char;
  }
  if (quoted) return null;
  if (field || closed || cells.length) result.push({ line: start, cells: [...cells, field] });
  return result;
}

function match(cells: string[], presets: readonly TransactionPreset[]) {
  const names = new Set(cells.map((value) => value.trim()));
  if (names.size !== cells.length) return undefined;
  return presets.find(
    ({ target, mapping }) =>
      target === "transactions" &&
      mapping.header.length === names.size &&
      mapping.header.every((name) => names.has(name)),
  );
}

export function readCsv(
  bytes: Uint8Array,
  presets: readonly TransactionPreset[] = [],
  replay?: Format,
): CsvFile | Refusal {
  const encoding = replay?.encoding ?? detectEncoding(bytes);
  let text: string;
  try {
    text = new TextDecoder(encoding, { fatal: true }).decode(bytes);
  } catch {
    return { kind: "refused", reason: "unreadable_file" };
  }
  if (!text.trim()) return { kind: "refused", reason: "empty_file" };
  let best: CsvFile | undefined;
  let bestScore = -1;
  for (const name of replay ? [replay.delimiter] : delimiter.options) {
    if (!replay && !text.includes(separators[name])) continue;
    const rows = records(text, separators[name]);
    if (!rows) continue;
    let headerIndex = -1;
    let preset: TransactionPreset | undefined;
    for (const [index, row] of rows.entries()) {
      if (replay && row.line !== replay.header_line) continue;
      if (headerIndex < 0 && row.cells.some((cell) => cell.trim())) headerIndex = index;
      if (presets.length) preset = match(row.cells, presets);
      if (preset || replay) {
        headerIndex = index;
        break;
      }
    }
    const header = rows[headerIndex];
    if (!header) continue;
    const file: CsvFile = {
      kind: "file",
      encoding,
      delimiter: name,
      header_line: header.line,
      header: header.cells.map((cell) => cell.trim()),
      records: rows.slice(headerIndex + 1),
    };
    if (preset) {
      if (file.header_line === 1) return { ...file, preset };
      if (!best?.preset || file.header_line < best.header_line) best = { ...file, preset };
      continue;
    }
    const width = file.header.length;
    if (!replay && width < 2) continue;
    const score = rows.filter((row) => row.cells.length === width).length;
    if (
      !best?.preset &&
      (score > bestScore || (score === bestScore && width > (best?.header.length ?? 0)))
    ) {
      best = file;
      bestScore = score;
    }
  }
  if (!best) return { kind: "refused", reason: "unreadable_file" };
  if (new Set(best.header).size !== best.header.length)
    return { kind: "refused", reason: "duplicate_headers" };
  return best;
}
