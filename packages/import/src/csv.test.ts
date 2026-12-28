import { expect, test } from "bun:test";

import { readCsv } from "./csv";

const encode = (text: string) => new TextEncoder().encode(text);

test("quotes protect separators, escaped quotes and embedded line breaks, preserving physical lines", () => {
  expect(readCsv(encode('\ufeff D ,B,C\r\n1,"a,b""c\r\nd",3\r2,4,\n'))).toMatchObject({
    kind: "file",
    header: ["D", "B", "C"],
    header_line: 1,
    encoding: "utf-8",
    delimiter: "comma",
    records: [
      { line: 2, cells: ["1", 'a,b"c\r\nd', "3"] },
      { line: 4, cells: ["2", "4", ""] },
    ],
  });
});

test("all four encodings and separators, including UTF-16 without a signature", () => {
  const utf16 = Buffer.from("D;C\r\n1;€", "utf16le");
  for (const bom of ["", "\ufeff"]) {
    const le = Buffer.concat([Buffer.from(bom, "utf16le"), utf16]);
    expect(readCsv(le)).toMatchObject({
      encoding: "utf-16le",
      delimiter: "semicolon",
      records: [{ line: 2, cells: ["1", "€"] }],
    });
    expect(readCsv(le.swap16())).toMatchObject({
      encoding: "utf-16be",
      delimiter: "semicolon",
      records: [{ line: 2, cells: ["1", "€"] }],
    });
  }
  expect(readCsv(new Uint8Array([...encode("D\tC\n1\t"), 0x80]))).toMatchObject({
    encoding: "windows-1252",
    delimiter: "tab",
    records: [{ line: 2, cells: ["1", "€"] }],
  });
  expect(readCsv(encode("\r\nD|C\r1,20|€"))).toMatchObject({
    header_line: 2,
    encoding: "utf-8",
    delimiter: "pipe",
  });
});

test("duplicate names refuse only the selected header, before the model sees any cells", () => {
  expect(readCsv(encode("\n\ufeffD, C ,C"))).toEqual({
    kind: "refused",
    reason: "duplicate_headers",
  });
  expect(readCsv(encode("D,C,c"))).toMatchObject({ kind: "file", header: ["D", "C", "c"] });
  expect(readCsv(encode('D,C\n"open,1'))).toEqual({ kind: "refused", reason: "unreadable_file" });
  expect(readCsv(encode("  \r\n"))).toEqual({ kind: "refused", reason: "empty_file" });
});
