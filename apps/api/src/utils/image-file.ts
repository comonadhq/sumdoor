import { crc32 } from "node:zlib";

type ReadExif = (data: Buffer) => void;
type Dimensions = (width: number, height: number) => boolean;

// Source: DS-233. Bound decode work before the first pixel transform.
const MAX_JPEG_SCANS = 64;
const MAX_SEQUENTIAL_SCANS = 4;

export const PNG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const PNG_CHUNKS = new Set([
  "IHDR",
  "PLTE",
  "IDAT",
  "IEND",
  "tRNS",
  "cHRM",
  "gAMA",
  "iCCP",
  "sBIT",
  "sRGB",
  "bKGD",
  "pHYs",
  "acTL",
  "fcTL",
  "fdAT",
]);
const WEBP_CHUNKS = new Set(["VP8X", "ICCP", "ANIM", "ANMF", "ALPH", "VP8 ", "VP8L"]);

export function png(
  bytes: Buffer,
  dimensions: Dimensions,
  { readExif, stripProfile }: { readExif?: ReadExif; stripProfile?: boolean } = {},
) {
  const output = Buffer.allocUnsafe(bytes.length);
  let size = bytes.copy(output, 0, 0, 8);
  let image = false;
  for (let at = 8; at + 12 <= bytes.length;) {
    const length = bytes.readUInt32BE(at);
    const end = at + 12 + length;
    if (
      end > bytes.length ||
      crc32(bytes.subarray(at + 4, end - 4)) !== bytes.readUInt32BE(end - 4)
    )
      return null;
    const kind = bytes.toString("latin1", at + 4, at + 8);
    if ((at === 8) !== (kind === "IHDR")) return null;
    if (
      kind === "IHDR" &&
      (length !== 13 || !dimensions(bytes.readUInt32BE(at + 8), bytes.readUInt32BE(at + 12)))
    )
      return null;
    if (
      kind === "fcTL" &&
      (length !== 26 || !dimensions(bytes.readUInt32BE(at + 12), bytes.readUInt32BE(at + 16)))
    )
      return null;
    if (kind === "IDAT" && length > 0) image = true;
    if (kind === "eXIf") readExif?.(bytes.subarray(at + 8, end - 4));
    if (PNG_CHUNKS.has(kind) && !(stripProfile && kind === "iCCP"))
      size += bytes.copy(output, size, at, end);
    if (kind === "IEND")
      return image && !length && end === bytes.length ? output.subarray(0, size) : null;
    at = end;
  }
  return null;
}

// Source: CIPA Exif, TIFF IFD0 Orientation (0x0112), one inline SHORT.
const ORIENTATIONS = [1, 2, 3, 4, 5, 6, 7, 8] as const;
export type Orientation = (typeof ORIENTATIONS)[number];

function exifOrientation(app1: Buffer) {
  if (app1.length < 14 || app1.toString("latin1", 0, 6) !== "Exif\0\0") return;
  return tiffOrientation(app1.subarray(6));
}

export function tiffOrientation(bytes: Buffer) {
  if (bytes.length < 8) return;
  const tiff = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  const order = tiff.getUint16(0);
  const little = order === 0x4949;
  if ((!little && order !== 0x4d4d) || tiff.getUint16(2, little) !== 42) return;
  const ifd = tiff.getUint32(4, little);
  if (ifd < 8 || ifd + 2 > tiff.byteLength) return;
  const count = tiff.getUint16(ifd, little);
  const end = ifd + 2 + 12 * count;
  if (end + 4 > tiff.byteLength) return;
  for (let tag = ifd + 2; tag < end; tag += 12) {
    if (tiff.getUint16(tag, little) !== 0x0112) continue;
    if (tiff.getUint16(tag + 2, little) !== 3 || tiff.getUint32(tag + 4, little) !== 1) return;
    return ORIENTATIONS[tiff.getUint16(tag + 8, little) - 1];
  }
}

type JpegMarkers = "jfif" | "decode" | false;

export function inspectJpeg(
  bytes: Buffer,
  dimensions: Dimensions,
  target?: { output: Buffer; keep: JpegMarkers },
) {
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  let at = 2,
    start = 0,
    size = 0;
  let width = 0,
    height = 0,
    scans = 0;
  let frame: number | undefined;
  let orientation: Orientation | undefined;
  while (at < bytes.length) {
    const marker = at;
    if (bytes[at++] !== 0xff) return null;
    while (bytes[at] === 0xff) at++;
    const code = bytes[at++];
    if (code === 0xd9) {
      if (!scans) return null;
      if (target) size += bytes.copy(target.output, size, start, at);
      return { size, width, height, orientation };
    }
    if (
      code === undefined ||
      code < 0xc0 ||
      (code >= 0xd0 && code <= 0xd8) ||
      at + 2 > bytes.length
    )
      return null;
    const length = bytes.readUInt16BE(at);
    const end = at + length;
    if (length < 2 || end > bytes.length) return null;
    if (code <= 0xcf && code !== 0xc4 && code !== 0xc8 && code !== 0xcc) {
      if (frame) return null;
      if (length < 11 || length !== 8 + 3 * bytes.readUInt8(at + 7)) return null;
      frame = code;
      width = bytes.readUInt16BE(at + 5);
      height = bytes.readUInt16BE(at + 3);
      if (!dimensions(width, height)) return null;
    }
    if (!scans && code === 0xe1) orientation ??= exifOrientation(bytes.subarray(at + 2, end));
    if (target && ((code >= 0xe0 && code <= 0xef) || code === 0xfe)) {
      const plainJfif =
        target.keep &&
        code === 0xe0 &&
        length === 16 &&
        bytes.toString("latin1", at + 2, at + 7) === "JFIF\0" &&
        bytes.readUInt16BE(end - 2) === 0;
      const plainAdobe =
        target.keep === "decode" &&
        code === 0xee &&
        length === 14 &&
        bytes.toString("latin1", at + 2, at + 7) === "Adobe";
      if (!plainJfif && !plainAdobe) {
        size += bytes.copy(target.output, size, start, marker);
        start = end;
      }
    }
    at = end;
    if (code === 0xda) {
      if (!frame || length < 8 || length !== 6 + 2 * bytes.readUInt8(end - length + 2)) return null;
      if (++scans > (frame === 0xc2 ? MAX_JPEG_SCANS : MAX_SEQUENTIAL_SCANS)) return null;
      const data = at;
      // Source: ITU-T T.81 §B.1.1.2. Fill bytes can precede restart markers.
      while (at < bytes.length) {
        if (bytes[at] !== 0xff) {
          at++;
          continue;
        }
        if (bytes[at + 1] === 0) {
          at += 2;
          continue;
        }
        let next = at + 1;
        while (bytes[next] === 0xff) next++;
        const restart = bytes[next];
        if (restart === undefined || restart < 0xd0 || restart > 0xd7) break;
        at = next + 1;
      }
      if (at === data) return null;
    }
  }
  return null;
}

export function stripJpeg(bytes: Buffer, dimensions: Dimensions, keep: JpegMarkers) {
  const output = Buffer.allocUnsafe(bytes.length);
  const info = inspectJpeg(bytes, dimensions, { output, keep });
  return info && { ...info, bytes: output.subarray(0, info.size) };
}

function webpImage(kind: string, data: Buffer, dimensions: Dimensions) {
  if (
    kind === "VP8 " &&
    data.length > 10 &&
    (data.readUInt8(0) & 1) === 0 &&
    data.readUIntLE(3, 3) === 0x2a019d
  ) {
    return dimensions(data.readUInt16LE(6) & 0x3fff, data.readUInt16LE(8) & 0x3fff);
  }
  if (kind === "VP8L" && data.length > 5 && data[0] === 0x2f) {
    const bits = data.readUInt32LE(1);
    return bits >>> 29 === 0 && dimensions((bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1);
  }
  return false;
}

interface WebpOptions {
  readExif?: ReadExif;
  animated?: boolean;
}

function webpChunks(
  bytes: Buffer,
  nested: boolean,
  dimensions: Dimensions,
  { readExif, animated = true }: WebpOptions = {},
): Buffer | null {
  const output = Buffer.allocUnsafe(bytes.length);
  let size = 0,
    image = false;
  for (let at = 0; at < bytes.length;) {
    if (at + 8 > bytes.length) return null;
    const length = bytes.readUInt32LE(at + 4);
    const end = at + 8 + length + (length % 2);
    if (end > bytes.length) return null;
    const kind = bytes.toString("latin1", at, at + 4);
    const data = bytes.subarray(at + 8, at + 8 + length);
    if (!animated && (kind === "ANIM" || kind === "ANMF")) return null;
    if (kind === "EXIF") readExif?.(data);
    if (kind === "VP8X") {
      if (
        nested ||
        at !== 0 ||
        length !== 10 ||
        (!animated && (data.readUInt8(0) & 0x02) !== 0) ||
        !dimensions(data.readUIntLE(4, 3) + 1, data.readUIntLE(7, 3) + 1)
      )
        return null;
      size += bytes.copy(output, size, at, end);
      output[8] = data.readUInt8(0) & ~0x0c;
    } else if (kind === "ANMF") {
      if (
        nested ||
        length < 16 ||
        !dimensions(data.readUIntLE(6, 3) + 1, data.readUIntLE(9, 3) + 1)
      )
        return null;
      const frame = webpChunks(data.subarray(16), true, dimensions);
      if (!frame) return null;
      size += bytes.copy(output, size, at, at + 24);
      output.writeUInt32LE(frame.length + 16, size - 20);
      size += frame.copy(output, size);
      image = true;
    } else if (WEBP_CHUNKS.has(kind)) {
      if (kind === "VP8 " || kind === "VP8L") {
        if (!webpImage(kind, data, dimensions)) return null;
        image = true;
      }
      size += bytes.copy(output, size, at, end);
    }
    at = end;
  }
  return image ? output.subarray(0, size) : null;
}

export function webp(bytes: Buffer, dimensions: Dimensions, options?: WebpOptions) {
  if (bytes.readUInt32LE(4) !== bytes.length - 8) return null;
  const chunks = webpChunks(bytes.subarray(12), false, dimensions, options);
  if (!chunks) return null;
  const clean = Buffer.concat([bytes.subarray(0, 12), chunks]);
  clean.writeUInt32LE(clean.length - 8, 4);
  return clean;
}
