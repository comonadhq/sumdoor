import { createHash } from "node:crypto";

import decodeJpeg, { init as initJpeg } from "@jsquash/jpeg/decode.js";
import decodePng, { init as initPng } from "@jsquash/png/decode.js";
import resize, { initResize } from "@jsquash/resize";
import decodeWebp, { init as initWebp } from "@jsquash/webp/decode.js";
import encodeWebp, { init as initEncoder } from "@jsquash/webp/encode.js";
import { LOGO_UPLOAD_MAX_BYTES, LOGO_UPLOAD_MAX_PX } from "@sumdoor/merchants";

import {
  type Orientation,
  PNG,
  png,
  stripJpeg,
  tiffOrientation,
  webp,
} from "../../utils/image-file";

// Source: ADR 0018 D3
const OUTPUT_PX = 256;

function dimensions(width: number, height: number) {
  return width > 0 && height > 0 && width <= LOGO_UPLOAD_MAX_PX && height <= LOGO_UPLOAD_MAX_PX;
}

export function inspectLogo(bytes: Buffer) {
  if (!bytes.length || bytes.length > LOGO_UPLOAD_MAX_BYTES) return null;
  let orientation: Orientation | undefined;
  const readExif = (data: Buffer) => {
    const tiff = data.toString("latin1", 0, 6) === "Exif\0\0" ? data.subarray(6) : data;
    orientation ??= tiffOrientation(tiff);
  };
  if (bytes.subarray(0, 8).equals(PNG)) {
    const clean = png(bytes, dimensions, { readExif, stripProfile: true });
    return clean && { bytes: clean, orientation, decode: decodePng };
  }
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    const clean = stripJpeg(bytes, dimensions, "decode");
    return clean && { bytes: clean.bytes, orientation: clean.orientation, decode: decodeJpeg };
  }
  if (bytes.toString("latin1", 0, 4) === "RIFF" && bytes.toString("latin1", 8, 12) === "WEBP") {
    const clean = webp(bytes, dimensions, { readExif, animated: false });
    return clean && { bytes: clean, orientation, decode: decodeWebp };
  }
  return null;
}

function wasm(path: string) {
  return Bun.file(import.meta.resolveSync(path)).arrayBuffer();
}

async function loadCodecs() {
  await Promise.all([
    wasm("@jsquash/png/codec/pkg/squoosh_png_bg.wasm").then(initPng),
    wasm("@jsquash/jpeg/codec/dec/mozjpeg_dec.wasm").then((wasmBinary) => initJpeg({ wasmBinary })),
    wasm("@jsquash/webp/codec/dec/webp_dec.wasm").then((wasmBinary) => initWebp({ wasmBinary })),
    initEncoder({
      locateFile: (file: string) => import.meta.resolve(`@jsquash/webp/codec/enc/${file}`),
    }),
    wasm("@jsquash/resize/lib/resize/pkg/squoosh_resize_bg.wasm").then(initResize),
  ]);
}

let codecs: Promise<void> | undefined;
let logoReady: Promise<void> | undefined;

type Pixels = Awaited<ReturnType<typeof decodeWebp>>;

function orient(image: Pixels, orientation: Orientation = 1): Pixels {
  if (orientation === 1) return image;
  const transpose = orientation >= 5;
  const width = transpose ? image.height : image.width;
  const height = transpose ? image.width : image.height;
  const mirrorX = [2, 3, 6, 7].includes(orientation);
  const mirrorY = [3, 4, 7, 8].includes(orientation);
  const data = new Uint8ClampedArray(image.data.length);
  for (let y = 0; y < image.height; y++) {
    for (let x = 0; x < image.width; x++) {
      const u = transpose ? y : x;
      const v = transpose ? x : y;
      const col = mirrorX ? width - u - 1 : u;
      const row = mirrorY ? height - v - 1 : v;
      const start = (y * image.width + x) * 4;
      data.set(image.data.subarray(start, start + 4), (row * width + col) * 4);
    }
  }
  return { data, width, height, colorSpace: "srgb" };
}

export async function processLogoUpload(bytes: Buffer) {
  const input = inspectLogo(bytes);
  if (!input) return null;

  const previous = logoReady;
  const slot = Promise.withResolvers<void>();
  logoReady = slot.promise;
  if (previous) await previous;
  try {
    await (codecs ??= loadCodecs().catch((error) => {
      codecs = undefined;
      throw error;
    }));
    return await convertLogo(input);
  } finally {
    slot.resolve();
  }
}

async function convertLogo(input: NonNullable<ReturnType<typeof inspectLogo>>) {
  let pixels: Pixels;
  try {
    pixels = await input.decode(new Uint8Array(input.bytes).buffer);
  } catch {
    return null;
  }
  if (!dimensions(pixels.width, pixels.height)) return null;
  const scale = OUTPUT_PX / Math.max(pixels.width, pixels.height);
  if (scale < 1) {
    pixels = await resize(pixels, {
      width: Math.max(1, Math.round(pixels.width * scale)),
      height: Math.max(1, Math.round(pixels.height * scale)),
    });
  }
  const image = orient(pixels, input.orientation);
  const output = Buffer.from(await encodeWebp(image));
  return {
    bytes: output,
    width: image.width,
    height: image.height,
    etag: createHash("sha256").update(output).digest("hex"),
  };
}
