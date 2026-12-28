import { expect, spyOn, test } from "bun:test";
import { createHash } from "node:crypto";
import { crc32, deflateSync } from "node:zlib";

import * as pngCodec from "@jsquash/png/decode.js";
import decodeWebp from "@jsquash/webp/decode.js";
import * as encoder from "@jsquash/webp/encode.js";
import { LOGO_UPLOAD_MAX_BYTES, LOGO_UPLOAD_MAX_PX } from "@sumdoor/merchants";

import { inspectLogo, processLogoUpload } from "../logo-upload";

const jpeg = Buffer.from(
  "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAAYADADASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAb/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFgEBAQEAAAAAAAAAAAAAAAAABwgG/8QAGREBAAMBAQAAAAAAAAAAAAAAAESCwgYH/9oADAMBAAIRAxEAPwCLAZk4iQV6QJfncmmh73ke+QAmD1XgJoUIJACX53Jpoe95HvkAJg9f/9k=",
  "base64",
);
const progressive = Buffer.from(
  "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wgARCAAYADADASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAX/xAAWAQEBAQAAAAAAAAAAAAAAAAAGBwX/2gAMAwEAAhADEAAAAYozHCPYjpTwJj1gTShI4lPAmPf/xAAUEAEAAAAAAAAAAAAAAAAAAABA/9oACAEBAAEFAhf/xAAZEQACAwEAAAAAAAAAAAAAAAAFEEOBwQD/2gAIAQMBAT8B49HeM9HeL//EABkRAAIDAQAAAAAAAAAAAAAAAAYQQ4HBAP/aAAgBAgEBPwHh2StY7JWr/8QAFBABAAAAAAAAAAAAAAAAAAAAQP/aAAgBAQAGPwIX/8QAFBABAAAAAAAAAAAAAAAAAAAAQP/aAAgBAQABPyEX/9oADAMBAAIAAwAAABAFf8F//wD/xAAUEQEAAAAAAAAAAAAAAAAAAAAg/9oACAEDAQE/EERf/8QAFBEBAAAAAAAAAAAAAAAAAAAAIP/aAAgBAgEBPxBM3//EABQQAQAAAAAAAAAAAAAAAAAAAED/2gAIAQEAAT8QF//Z",
  "base64",
);
const lossless = Buffer.from(
  "UklGRiYAAABXRUJQVlA4TBoAAAAvL8AFAA8Q87//8x8OxILJ/KUz6I7of1Q4AQ==",
  "base64",
);
const lossy = Buffer.from(
  "UklGRmAAAABXRUJQVlA4IFQAAABwBACdASowABgAPm0skkWkIqGYBABABsSgDCucD+AfgBpgPwA/WYA/qOpKgAD+8Jq4ieFv2uEwAzhC//ID/xv//rBV0vX/XgX4LBNPvj8wTNgAAAA=",
  "base64",
);
const extended = Buffer.from(
  "UklGRpIAAABXRUJQVlA4WAoAAAAMAAAALwAAFwAAVlA4IFQAAABwBACdASowABgAPm0skkWkIqGYBABABsSgDCucD+AfgBpgPwA/WYA/qOpKgAD+8Jq4ieFv2uEwAzhC//ID/xv//rBV0vX/XgX4LBNPvj8wTNgAAABFWElGBwAAAHByaXZhdGUAWE1QIAcAAABwcml2YXRlAA==",
  "base64",
);

function chunk(kind: string, data: Buffer) {
  const bytes = Buffer.alloc(12 + data.length);
  bytes.writeUInt32BE(data.length);
  bytes.write(kind, 4);
  data.copy(bytes, 8);
  bytes.writeUInt32BE(crc32(bytes.subarray(4, -4)), bytes.length - 4);
  return bytes;
}

function png(width: number, height: number) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width);
  header.writeUInt32BE(height, 4);
  header.set([8, 2], 8);
  return Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"),
    chunk("IHDR", header),
    ...["tEXt", "iTXt", "zTXt"].map((type) => chunk(type, Buffer.from("location\0private"))),
    chunk("IDAT", deflateSync(Buffer.alloc(height * (width * 3 + 1)))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

function segment(marker: number, data: Buffer) {
  const header = Buffer.from([0xff, marker, 0, 0]);
  header.writeUInt16BE(data.length + 2, 2);
  return Buffer.concat([header, data]);
}

function tagged(photo: Buffer, orientation: number) {
  const exif = Buffer.from(
    "45786966000049492a0008000000010012010300010000000000000000000000",
    "hex",
  );
  exif[24] = orientation;
  return Buffer.concat([
    photo.subarray(0, 2),
    segment(0xe1, exif),
    segment(0xed, Buffer.from("IPTC private")),
    segment(0xfe, Buffer.from("private comment")),
    photo.subarray(2),
  ]);
}

test("[control:B18-BYTES] only a bounded PNG, JPEG or WebP reaches decode", async () => {
  expect(LOGO_UPLOAD_MAX_BYTES).toBe(1_048_576);
  expect(LOGO_UPLOAD_MAX_PX).toBe(2048);
  const large = Buffer.alloc(LOGO_UPLOAD_MAX_BYTES + 1);
  jpeg.copy(large);
  expect(inspectLogo(Buffer.alloc(0))).toBeNull();
  expect(inspectLogo(large.subarray(0, -1))).not.toBeNull();
  for (const bytes of [
    large,
    Buffer.from([255, 0, 19]),
    Buffer.from([255, 216, 255]),
    png(1, 2).subarray(0, 30),
    ...[
      "<svg/>",
      " \n<svg>",
      "<?xml version='1.0'?><svg/>",
      "logo.png\0<svg/>",
      "GIF89a",
      "\0\0\0\u0018ftypheic",
      "%PDF-1.7",
      "hello",
    ].map((text) => Buffer.from(text)),
  ]) {
    expect(inspectLogo(bytes)).toBeNull();
    expect(await processLogoUpload(bytes)).toBeNull();
  }
});

test("[control:B18-HEADERS] reject invalid axes and excessive scans before invoking any pixel decoder", () => {
  for (const size of [0, 4096]) {
    expect(inspectLogo(png(size, 1))).toBeNull();
    expect(inspectLogo(png(1, size))).toBeNull();
    for (const [photo, frame] of [
      [jpeg, 0xc0],
      [progressive, 0xc2],
    ] as const) {
      for (const offset of [5, 7]) {
        const copy = Buffer.from(photo);
        copy.writeUInt16BE(size, copy.indexOf(Buffer.from([0xff, frame])) + offset);
        expect(inspectLogo(copy)).toBeNull();
      }
    }
  }
  for (const offset of [26, 28]) {
    const bad = Buffer.from(lossy);
    bad.writeUInt16LE(4096, offset);
    expect(inspectLogo(bad)).toBeNull();
  }
  for (const shift of [0, 14]) {
    const bad = Buffer.from(lossless);
    bad.writeUInt32LE(4095 << shift, 21);
    expect(inspectLogo(bad)).toBeNull();
  }
  for (const offset of [24, 27, extended.indexOf("VP8 ") + 14]) {
    const bad = Buffer.from(extended);
    bad.writeUInt16LE(4096, offset);
    expect(inspectLogo(bad)).toBeNull();
  }
  for (const [photo, limit] of [
    [jpeg, 4],
    [progressive, 64],
  ] as const) {
    const start = photo.indexOf(Buffer.from([0xff, 0xda]));
    const scan = photo.subarray(start, start + 2 + photo.readUInt16BE(start + 2) + 1);
    const scans = (count: number) =>
      Buffer.concat([
        photo.subarray(0, start),
        ...Array.from({ length: count }, () => scan),
        Buffer.from([0xff, 0xd9]),
      ]);
    expect(inspectLogo(scans(limit))).not.toBeNull();
    expect(inspectLogo(scans(limit + 1))).toBeNull();
  }
});

async function converted(input: Buffer, width: number, height: number) {
  const result = await processLogoUpload(input);
  if (!result) throw new Error("valid logo rejected");
  const { bytes, etag } = result;
  expect([result.width, result.height]).toEqual([width, height]);
  expect(bytes.toString("latin1", 0, 4)).toBe("RIFF");
  expect(bytes.toString("latin1", 8, 12)).toBe("WEBP");
  expect(bytes.readUInt32LE(4)).toBe(bytes.length - 8);
  for (let i = 12; i < bytes.length;) {
    expect(["VP8 ", "VP8L", "VP8X", "ALPH"]).toContain(bytes.toString("latin1", i, i + 4));
    const length = bytes.readUInt32LE(i + 4);
    i += 8 + length + (length % 2);
  }
  expect(bytes.toString("latin1")).not.toMatch(/Exif|EXIF|XMP|IPTC|tEXt|zTXt|iTXt|private/);
  expect(etag).toBe(createHash("sha256").update(bytes).digest("hex"));
  expect(await processLogoUpload(input)).toEqual(result);
  const pixels = await decodeWebp(new Uint8Array(bytes).buffer);
  expect([pixels.width, pixels.height]).toEqual([width, height]);
  return pixels;
}

async function coldProcessor() {
  delete require.cache[require.resolve("../logo-upload")];
  return (await import("../logo-upload")).processLogoUpload;
}

test("[control:B18-ABI] WebP uses the encoder exports for this runtime and round-trips pixels", async () => {
  const simd = await Bun.file(
    import.meta.resolveSync("@jsquash/webp/codec/enc/webp_enc_simd.wasm"),
  ).arrayBuffer();
  const init = spyOn(encoder, "init");
  try {
    const upload = await coldProcessor();
    const image = await upload(png(16, 8));
    if (!image) throw new Error("valid logo rejected");
    const pixels = await decodeWebp(new Uint8Array(image.bytes).buffer);
    expect([pixels.width, pixels.height]).toEqual([16, 8]);
    expect(init).toHaveBeenCalledTimes(1);
    const module = await init.mock.results[0]?.value;
    if (
      !module ||
      typeof module !== "object" ||
      !("asm" in module) ||
      !module.asm ||
      typeof module.asm !== "object"
    )
      throw new Error("missing WebP encoder exports");
    expect("F" in module.asm).toBe(WebAssembly.validate(simd));
  } finally {
    init.mockRestore();
  }
});

test("[control:B18-WEBP] resize and re-encode real rasters without metadata, preserving aspect ratio and version", async () => {
  await converted(png(2048, 1024), 256, 128);
  await converted(png(1, 2048), 1, 256);
  for (const bytes of [jpeg, progressive, lossless, lossy, extended])
    await converted(bytes, 48, 24);
});

test("[control:B18-ORIENT] apply EXIF before discarding the JPEG metadata", async () => {
  for (let orientation = 1; orientation <= 8; orientation++) {
    const swapped = orientation >= 5;
    const image = await converted(tagged(jpeg, orientation), swapped ? 24 : 48, swapped ? 48 : 24);
    const redFirst = [1, 4, 5, 6].includes(orientation);
    expect(image.data[redFirst ? 0 : 2]).toBeGreaterThan(200);
    expect(image.data[image.data.length - (redFirst ? 2 : 4)]).toBeGreaterThan(200);
  }
});

test("[control:B18-QUEUE] only one logo at a time holds pixels from decode through encode", async () => {
  let active = 0;
  let peak = 0;
  const decode = pngCodec.default;
  const encode = encoder.default;
  const decoding = spyOn(pngCodec, "default").mockImplementation((bytes) => {
    peak = Math.max(peak, ++active);
    return decode(bytes);
  });
  const encoding = spyOn(encoder, "default").mockImplementation(async (...args) => {
    try {
      return await encode(...args);
    } finally {
      active--;
    }
  });
  try {
    const bytes = png(512, 256);
    const uploads = await Promise.all(Array.from({ length: 4 }, () => processLogoUpload(bytes)));
    expect(uploads.map((logo) => logo?.width)).toEqual([256, 256, 256, 256]);
    expect(active).toBe(0);
    expect(peak).toBe(1);
  } finally {
    decoding.mockRestore();
    encoding.mockRestore();
  }
});

test("[control:B18-RETRY] a transient codec failure releases the slot and the next upload retries", async () => {
  const upload = await coldProcessor();
  const init = spyOn(encoder, "init").mockRejectedValueOnce(new Error("codec unavailable"));
  try {
    const bytes = png(16, 8);
    await expect(upload(bytes)).rejects.toThrow("codec unavailable");
    expect((await upload(bytes))?.height).toBe(8);
    expect(init).toHaveBeenCalledTimes(2);
  } finally {
    init.mockRestore();
  }
});

test("[control:B18-STILL] reject WebP animation flags, headers and frames before decode", () => {
  const anim = Buffer.alloc(14);
  anim.write("ANIM");
  anim.writeUInt32LE(6, 4);
  const frame = Buffer.alloc(24);
  frame.write("ANMF");
  frame.writeUInt32LE(16 + lossy.length - 12, 4);
  frame.writeUIntLE(47, 14, 3);
  frame.writeUIntLE(23, 17, 3);
  const image = lossy.subarray(12);
  function container(flags: number, ...chunks: Buffer[]) {
    const bytes = Buffer.concat([extended.subarray(0, 30), ...chunks]);
    bytes.writeUInt32LE(bytes.length - 8, 4);
    bytes[20] = flags;
    return bytes;
  }
  expect(inspectLogo(container(0, image))).not.toBeNull();
  expect(inspectLogo(container(0, anim, image))).toBeNull();
  expect(inspectLogo(container(0, frame, image))).toBeNull();
  expect(inspectLogo(container(2, anim, frame, image))).toBeNull();
  expect(inspectLogo(container(2, image))).toBeNull();
});

test("[control:B18-PROFILE] remove the compressed PNG profile before decode", async () => {
  const original = png(12, 8);
  const profile = chunk(
    "iCCP",
    Buffer.concat([Buffer.from("profile\0\0"), deflateSync(Buffer.alloc(4096))]),
  );
  const bytes = Buffer.concat([original.subarray(0, 33), profile, original.subarray(33)]);
  expect(inspectLogo(bytes)?.bytes).toEqual(inspectLogo(original)?.bytes);
  await converted(bytes, 12, 8);
});
