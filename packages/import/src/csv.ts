import {
  type BatchMapping,
  type Delimiter,
  delimiter,
  type Encoding,
  headerNames,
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

function decodeCsv(bytes: Uint8Array, encoding: Encoding) {
  const text = new TextDecoder(encoding, { fatal: true }).decode(bytes);
  if (text.includes("\0")) throw new Error("Invalid CSV");
  return text;
}

function* records(text: string, separator: string): Generator<CsvRecord, boolean> {
  let cells: string[] = [];
  let line = 1;
  let start = 1;
  let from = 0;
  let quoted = false;
  let closed = false;
  const cell = (end: number) =>
    closed ? text.slice(from + 1, end - 1).replaceAll('""', '"') : text.slice(from, end);
  for (let i = 0; i < text.length; i++) {
    const char = text.charAt(i);
    const newline = char === "\r" || char === "\n";
    if (newline) line++;
    if (quoted) {
      if (char === '"') {
        if (text[i + 1] === '"') i++;
        else {
          quoted = false;
          closed = true;
        }
      }
    } else if (char === separator || newline) {
      cells.push(cell(i));
      closed = false;
      if (newline) {
        yield { line: start, cells };
        cells = [];
        start = line;
      }
    } else if (closed) return false;
    else if (char === '"') {
      if (i !== from) return false;
      quoted = true;
    }
    if (char === "\r" && text[i + 1] === "\n") i++;
    if (!quoted && (char === separator || newline)) from = i + 1;
  }
  if (quoted) return false;
  if (from < text.length || cells.length)
    yield { line: start, cells: [...cells, cell(text.length)] };
  return true;
}

function match(cells: string[], presets: readonly TransactionPreset[]) {
  const names = headerNames(cells);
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
    text = decodeCsv(bytes, encoding);
  } catch {
    return { kind: "refused", reason: "unreadable_file" };
  }
  if (!text.trim()) return { kind: "refused", reason: "empty_file" };
  let best: CsvFile | undefined;
  let bestScore = -1;
  for (const name of replay ? [replay.delimiter] : delimiter.options) {
    if (!replay && !text.includes(separators[name])) continue;
    const stream = records(text, separators[name]);
    const rows: CsvRecord[] = [];
    let next = stream.next();
    while (!next.done) {
      rows.push(next.value);
      next = stream.next();
    }
    if (!next.value) continue;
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
  if (headerNames(best.header).size !== best.header.length)
    return { kind: "refused", reason: "duplicate_headers" };
  return best;
}

export function* replayCsv(
  bytes: Uint8Array,
  { encoding, delimiter, header_line }: Format,
  chunkSize: number,
): Generator<CsvFile> {
  if (!Number.isSafeInteger(chunkSize) || chunkSize < 1)
    throw new RangeError("Invalid CSV chunk size");
  const text = decodeCsv(bytes, encoding);
  const stream = records(text, separators[delimiter]);
  let header: string[] | undefined;
  let chunk: CsvRecord[] = [];
  for (;;) {
    const next = stream.next();
    if (next.done) {
      if (!next.value || !header) throw new Error("Invalid CSV");
      if (chunk.length)
        yield { kind: "file", encoding, delimiter, header_line, header, records: chunk };
      return;
    }
    const row = next.value;
    if (row.line < header_line) continue;
    if (row.line === header_line) {
      header = row.cells.map((cell) => cell.trim());
      if (headerNames(header).size !== header.length) throw new Error("Duplicate headers");
    } else if (header) {
      chunk.push(row);
      if (chunk.length === chunkSize) {
        yield { kind: "file", encoding, delimiter, header_line, header, records: chunk };
        chunk = [];
      }
    }
  }
}
