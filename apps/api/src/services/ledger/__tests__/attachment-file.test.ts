import { expect, test } from "bun:test";
import { crc32 } from "node:zlib";

import { checkAttachment, MAX_ATTACHMENT_BYTES } from "../attachment-file";
import {
  gps,
  jpeg,
  lossless,
  lossy,
  png,
  progressive,
  taggedPng,
  taggedWebp,
} from "./attachment-fixtures";

test("[control:B09-S5-IMAGE] strip EXIF, GPS, text and XMP without changing image data", () => {
  expect(gps.includes("Exif")).toBe(true);
  expect(gps.includes("GPS")).toBe(true);
  expect(checkAttachment(gps)?.bytes.equals(jpeg)).toBe(true);
  expect(checkAttachment(progressive)?.bytes.includes("Exif")).toBe(false);
  expect(checkAttachment(taggedPng)?.bytes.equals(png)).toBe(true);
  const clean = checkAttachment(taggedWebp)?.bytes;
  if (!clean) throw new Error("expected a WebP");
  expect(clean.readUInt32LE(4)).toBe(clean.length - 8);
  expect(clean.readUInt8(20) & 12).toBe(0);
  expect(clean.includes("EXIF")).toBe(false);
  expect(clean.includes("XMP ")).toBe(false);
  expect(clean.subarray(30).equals(lossy.subarray(12))).toBe(true);
  for (const original of [lossy, lossless, jpeg, png, clean]) {
    expect(checkAttachment(original)?.bytes.equals(original)).toBe(true);
    expect(checkAttachment(original.subarray(0, -1))).toBeNull();
  }
});

test("reject forged headers and oversized dimensions before decoding, including extended WebP with an oversized inner frame", () => {
  const largePng = Buffer.from(png);
  largePng.writeUInt32BE(6000, 16);
  largePng.writeUInt32BE(6000, 20);
  largePng.writeUInt32BE(crc32(largePng.subarray(12, 29)), 29);
  const largeJpeg = Buffer.from(jpeg);
  largeJpeg.writeUInt16BE(8193, largeJpeg.indexOf(Buffer.from([255, 192])) + 5);
  const wide = Buffer.from(lossy);
  wide.writeUInt16LE(8193, 26);
  const tall = Buffer.from(lossless);
  tall.writeUInt32LE(8192 << 14, 21);
  const largeCanvas = Buffer.from(taggedWebp);
  largeCanvas.writeUIntLE(8192, 24, 3);
  const largeFrame = Buffer.from(taggedWebp);
  largeFrame.writeUInt16LE(8193, largeFrame.indexOf("VP8 ") + 14);
  for (const bytes of [
    largePng,
    largeJpeg,
    wide,
    tall,
    largeCanvas,
    largeFrame,
    Buffer.from("%PDF-<svg>"),
    Buffer.from([255, 216, 255, 217]),
    Buffer.alloc(MAX_ATTACHMENT_BYTES + 1),
  ]) {
    expect(checkAttachment(bytes)).toBeNull();
  }
  const pdf = Buffer.alloc(MAX_ATTACHMENT_BYTES, 32);
  pdf.write("%PDF-1.7\n");
  pdf.write("%%EOF", pdf.length - 5);
  expect(checkAttachment(pdf)?.bytes).toBe(pdf);
});
