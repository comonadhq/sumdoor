import { expect, spyOn, test } from "bun:test";
import { crc32 } from "node:zlib";

import { decodePDFRawStream, PDFArray, PDFDocument, PDFName, PDFRawStream } from "@cantoo/pdf-lib";

import { checkAttachment, decodeAttachmentBase64, MAX_ATTACHMENT_BYTES } from "../attachment-file";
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
import { receiptPdf } from "./pdf-fixture";

function expectRejectedBeforeDecode(file: string) {
  const decode = spyOn(Buffer, "from");
  try {
    expect(decodeAttachmentBase64(file)).toBeNull();
    expect(decode).not.toHaveBeenCalled();
  } finally {
    decode.mockRestore();
  }
}

test.each([
  "",
  "    ",
  "A A=",
  "AA$A",
  "AA*A",
  "AAA\n",
  "AA\r\n",
  "AĀAA",
  "AA-A",
  "AA_A",
  "data:application/pdf;base64,AAAA",
  "A",
  "AA",
  "AAA",
  "AA=",
  "AAAAA",
  "A===",
  "====",
  "AA==AAAA",
  "AA=A",
  "A=A=",
  "AB==",
  "AAB=",
])("decodeAttachmentBase64 rejects %j before decode", expectRejectedBeforeDecode);

test.each([
  ["AA==", [0]],
  ["/w==", [255]],
  ["//8=", [255, 255]],
  ["+/8A", [251, 255, 0]],
] as const)("decodeAttachmentBase64 accepts %s", (file, bytes) => {
  expect(decodeAttachmentBase64(file)).toEqual(Buffer.from(bytes));
});

test("decodeAttachmentBase64 accepts exactly 10 MiB", () => {
  const bytes = Buffer.alloc(MAX_ATTACHMENT_BYTES, 0xff);
  expect(decodeAttachmentBase64(bytes.toString("base64"))?.equals(bytes)).toBe(true);
});

test.each([1, 2, 3])(
  "decodeAttachmentBase64 rejects 10 MiB plus %i bytes before decode",
  (extra) => {
    expectRejectedBeforeDecode(Buffer.alloc(MAX_ATTACHMENT_BYTES + extra).toString("base64"));
  },
);

test("canonical base64 decodes once without a second encoded copy", () => {
  const decode = spyOn(Buffer, "from");
  const encode = spyOn(Buffer.prototype, "toString");
  try {
    const bytes = decodeAttachmentBase64("AQI=");
    expect(decode).toHaveBeenCalledTimes(1);
    expect(encode).not.toHaveBeenCalled();
    expect(bytes?.length).toBe(2);
  } finally {
    encode.mockRestore();
    decode.mockRestore();
  }
});

test("[control:B09-S5-IMAGE] strip EXIF, GPS, text and XMP without changing image data", async () => {
  expect(gps.includes("Exif")).toBe(true);
  expect(gps.includes("GPS")).toBe(true);
  expect((await checkAttachment(gps))?.bytes.equals(jpeg)).toBe(true);
  expect((await checkAttachment(progressive))?.bytes.includes("Exif")).toBe(false);
  expect((await checkAttachment(taggedPng))?.bytes.equals(png)).toBe(true);
  const clean = (await checkAttachment(taggedWebp))?.bytes;
  if (!clean) throw new Error("expected a WebP");
  expect(clean.readUInt32LE(4)).toBe(clean.length - 8);
  expect(clean.readUInt8(20) & 12).toBe(0);
  expect(clean.includes("EXIF")).toBe(false);
  expect(clean.includes("XMP ")).toBe(false);
  expect(clean.subarray(30).equals(lossy.subarray(12))).toBe(true);
  for (const original of [lossy, lossless, jpeg, png, clean]) {
    expect((await checkAttachment(original))?.bytes.equals(original)).toBe(true);
    expect(await checkAttachment(original.subarray(0, -1))).toBeNull();
  }
});

test("reject forged headers and oversized dimensions before decoding, including extended WebP with an oversized inner frame", async () => {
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
    expect(await checkAttachment(bytes)).toBeNull();
  }
  const pdf = Buffer.alloc(MAX_ATTACHMENT_BYTES, 32);
  pdf.write("%PDF-1.7\n");
  pdf.write("%%EOF", pdf.length - 5);
  expect(await checkAttachment(pdf)).toBeNull();
  expect(await checkAttachment(Buffer.from("....ftypheic"))).toBeNull();
});

test.each(["Type and XML", "Type", "Subtype"])(
  "reject a page stream with indirect metadata %s",
  async (indirect) => {
    const pdf = await PDFDocument.create({ updateMetadata: false });
    const { context } = pdf;
    const names =
      indirect === "Subtype"
        ? { Subtype: context.register(PDFName.of("XML")) }
        : {
            Type: context.register(PDFName.of("Metadata")),
            ...(indirect === "Type and XML" ? { Subtype: "XML" } : {}),
          };
    const stream = context.stream("<x:xmpmeta>PRIVATE-XMP</x:xmpmeta>", names);
    pdf.addPage().node.set(PDFName.of("Extra"), context.register(stream));
    const bytes = Buffer.from(await pdf.save({ useObjectStreams: false }));
    expect(await checkAttachment(bytes)).toBeNull();
  },
);

test("[control:INGEST-PDF] both pages retain their text without Info or page and catalogue XMP", async () => {
  const original = await receiptPdf();
  const result = await checkAttachment(original);
  if (!result) throw new Error("missing PDF");
  expect(result.bytes.includes("PRIVATE-XMP")).toBe(false);
  const pdf = await PDFDocument.load(result.bytes, { updateMetadata: false });
  expect(pdf.context.trailerInfo.Info).toBeUndefined();
  expect(pdf.getPageCount()).toBe(2);
  for (const [index, page] of pdf.getPages().entries()) {
    const contents = page.node.Contents();
    if (!(contents instanceof PDFArray)) throw new Error("missing contents");
    const stream = contents.lookup(0, PDFRawStream);
    const text = Buffer.from(decodePDFRawStream(stream).decode()).toString();
    const hex = /<([A-F0-9]+)> Tj/.exec(text)?.[1];
    expect(Buffer.from(hex ?? "", "hex").toString()).toBe("Receipt" + (index + 1));
  }
  expect((await checkAttachment(result.bytes))?.bytes.equals(result.bytes)).toBe(true);
  expect(await checkAttachment(original.subarray(0, -20))).toBeNull();
  pdf.getPage(0).node.set(PDFName.of("Contents"), pdf.context.nextRef());
  expect(
    await checkAttachment(Buffer.from(await pdf.save({ useObjectStreams: false }))),
  ).toBeNull();
});

test.each([
  ["EXIF", Buffer.from("Exif\0\0GPS_SECRET")],
  ["JFIF thumbnail", Buffer.concat([jpeg.subarray(6, 18), Buffer.from([1, 1, 1, 2, 3])])],
  ["JFXX extension", Buffer.from("JFXX\0\x13\x01\x01RGB")],
] as const)("strips APP0 %s and preserves the original JPEG", async (_, payload) => {
  const marker = Buffer.from([0xff, 0xe0, 0, 0]);
  marker.writeUInt16BE(payload.length + 2, 2);
  const tagged = Buffer.concat([jpeg.subarray(0, 20), marker, payload, jpeg.subarray(20)]);
  expect((await checkAttachment(tagged))?.bytes.equals(jpeg)).toBe(true);
});

test("strips private WebP chunks and restores the original RIFF length", async () => {
  const tagged = Buffer.concat([lossless, Buffer.from("GPS \x04\0\0\0test")]);
  tagged.writeUInt32LE(tagged.length - 8, 4);
  expect((await checkAttachment(tagged))?.bytes.equals(lossless)).toBe(true);
});

test("strips private PNG chunks with valid checksums", async () => {
  const chunk = Buffer.from("\0\0\0\x04pRvttest\0\0\0\0");
  chunk.writeUInt32BE(crc32(chunk.subarray(4, -4)), chunk.length - 4);
  const tagged = Buffer.concat([png.subarray(0, 33), chunk, png.subarray(33)]);
  expect((await checkAttachment(tagged))?.bytes.equals(png)).toBe(true);
});

test("a JPEG scan can contain a restart marker padded with FF", async () => {
  const frame = Buffer.from(jpeg);
  frame.writeUInt16BE(32, frame.indexOf(Buffer.from([0xff, 0xc0])) + 7);
  const scan = frame.indexOf(Buffer.from([0xff, 0xda]));
  const interval = Buffer.from([0xff, 0xdd, 0, 4, 0, 1]);
  const image = Buffer.concat([
    frame.subarray(0, scan),
    interval,
    frame.subarray(scan, -2),
    Buffer.from([0xff, 0xff, 0xd0]),
    frame.subarray(scan + 14),
  ]);
  expect((await checkAttachment(image))?.bytes.equals(image)).toBe(true);
});
