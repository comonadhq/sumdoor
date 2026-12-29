import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFName,
  type PDFObject,
  PDFStream,
} from "@cantoo/pdf-lib";

import { inspectJpeg, type Orientation, PNG, png, stripJpeg, webp } from "../../utils/image-file";

// Source: DS-231. Limit each side and the whole canvas before any pixel decode.
export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;
export const MAX_ATTACHMENT_BASE64_LENGTH = 4 * Math.ceil(MAX_ATTACHMENT_BYTES / 3);
const MAX_SIDE = 8192;
const MAX_PIXELS = 32_000_000;

const JPEG_QUALITIES = [80, 65, 50] as const;

const BASE64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const BASE64_SEXTETS = new Int8Array(128).fill(-1);
for (let i = 0; i < BASE64_ALPHABET.length; i++) {
  BASE64_SEXTETS[BASE64_ALPHABET.charCodeAt(i)] = i;
}

export function decodeAttachmentBase64(file: string): Buffer | null {
  if (!file.length || file.length > MAX_ATTACHMENT_BASE64_LENGTH || file.length % 4 !== 0)
    return null;
  const padding = file.endsWith("==") ? 2 : file.endsWith("=") ? 1 : 0;
  if ((file.length / 4) * 3 - padding > MAX_ATTACHMENT_BYTES) return null;
  let last = 0;
  for (let i = 0; i < file.length - padding; i++) {
    last = BASE64_SEXTETS[file.charCodeAt(i)] ?? -1;
    if (last < 0) return null;
  }
  if (padding === 1 && (last & 0x03) !== 0) return null;
  if (padding === 2 && (last & 0x0f) !== 0) return null;
  return Buffer.from(file, "base64");
}

function dimensions(width: number, height: number) {
  return (
    width > 0 &&
    height > 0 &&
    width <= MAX_SIDE &&
    height <= MAX_SIDE &&
    width * height <= MAX_PIXELS
  );
}

function orient(image: Bun.Image, orientation: Exclude<Orientation, 1>) {
  switch (orientation) {
    case 2:
      return image.flop();
    case 3:
      return image.rotate(180);
    case 4:
      return image.flip();
    case 5:
      return image.rotate(90).flop();
    case 6:
      return image.rotate(90);
    case 7:
      return image.rotate(90).flip();
    case 8:
      return image.rotate(270);
    default: {
      const exhaustive: never = orientation;
      return exhaustive;
    }
  }
}

async function encodeJpeg(image: Bun.Image) {
  for (const quality of JPEG_QUALITIES) {
    const encoded = await image.jpeg({ quality }).buffer();
    if (encoded.length <= MAX_ATTACHMENT_BYTES) return encoded;
  }
  return null;
}

// Source: DS-233. Each caller holds a DB connection. Only one can allocate native frames at a time.
let jpegReady: Promise<void> | undefined;

async function jpeg(bytes: Buffer) {
  const info = inspectJpeg(bytes, dimensions);
  if (!info) return null;
  const { width, height, orientation } = info;
  if (orientation === undefined || orientation === 1)
    return stripJpeg(bytes, dimensions, "jfif")?.bytes ?? null;

  const previous = jpegReady;
  const slot = Promise.withResolvers<void>();
  jpegReady = slot.promise;
  if (previous) await previous;
  let encoded: Buffer | null;
  try {
    const input = stripJpeg(bytes, dimensions, "decode");
    if (
      !input ||
      input.orientation !== orientation ||
      input.width !== width ||
      input.height !== height
    )
      return null;
    const image = new Bun.Image(input.bytes, { autoOrient: false, maxPixels: MAX_PIXELS });
    encoded = await encodeJpeg(orient(image, orientation));
  } catch {
    return null;
  } finally {
    slot.resolve();
  }
  if (!encoded) return null;
  const result = stripJpeg(encoded, dimensions, false);
  const swapped = orientation >= 5;
  if (result?.width !== (swapped ? height : width) || result.height !== (swapped ? width : height))
    return null;
  return result.bytes;
}

function stripMetadata(object: PDFObject) {
  if (object instanceof PDFArray) {
    for (const child of object.asArray()) stripMetadata(child);
    return;
  }
  const dict = object instanceof PDFStream ? object.dict : object;
  if (!(dict instanceof PDFDict)) return;
  dict.delete(PDFName.of("Metadata"));
  dict.delete(PDFName.of("PieceInfo"));
  for (const [, child] of dict.entries()) stripMetadata(child);
}

async function cleanPdf(bytes: Buffer) {
  try {
    const source = await PDFDocument.load(bytes, {
      updateMetadata: false,
      throwOnInvalidObject: true,
    });
    const pages = source.getPages();
    if (!pages.length || pages.length !== source.getPageCount()) return null;
    for (const page of pages) {
      const ref = page.node.get(PDFName.of("Contents"));
      if (!ref) continue;
      const contents = source.context.lookup(ref);
      if (contents instanceof PDFStream) continue;
      if (!(contents instanceof PDFArray)) return null;
      for (const part of contents.asArray()) {
        if (!(source.context.lookup(part) instanceof PDFStream)) return null;
      }
    }
    for (const [, object] of source.context.enumerateIndirectObjects()) stripMetadata(object);
    // A fresh page tree leaves the trailer, Info, old revisions and detached streams behind.
    const clean = await PDFDocument.create({ updateMetadata: false });
    for (const page of await clean.copyPages(source, source.getPageIndices())) clean.addPage(page);
    for (const [, object] of clean.context.enumerateIndirectObjects()) {
      if (
        object instanceof PDFStream &&
        (clean.context.lookup(object.dict.get(PDFName.of("Type"))) === PDFName.of("Metadata") ||
          clean.context.lookup(object.dict.get(PDFName.of("Subtype"))) === PDFName.of("XML"))
      )
        return null;
    }
    const result = Buffer.from(await clean.save({ useObjectStreams: false }));
    return result.length <= MAX_ATTACHMENT_BYTES ? result : null;
  } catch {
    return null;
  }
}

export async function checkAttachment(bytes: Buffer) {
  if (!bytes.length || bytes.length > MAX_ATTACHMENT_BYTES) return null;
  if (
    /^%PDF-[12]\.\d\s/.test(bytes.toString("latin1", 0, 10)) &&
    /%%EOF\s*$/.test(bytes.toString("latin1", Math.max(0, bytes.length - 1024)))
  ) {
    const clean = await cleanPdf(bytes);
    return clean && { bytes: clean, ext: "pdf", mediaType: "application/pdf" };
  }
  if (bytes.subarray(0, 8).equals(PNG)) {
    const clean = png(bytes, dimensions);
    return clean && { bytes: clean, ext: "png", mediaType: "image/png" };
  }
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    const clean = await jpeg(bytes);
    return clean && { bytes: clean, ext: "jpg", mediaType: "image/jpeg" };
  }
  if (bytes.toString("latin1", 0, 4) === "RIFF" && bytes.toString("latin1", 8, 12) === "WEBP") {
    const clean = webp(bytes, dimensions);
    return clean && { bytes: clean, ext: "webp", mediaType: "image/webp" };
  }
  return null;
}
