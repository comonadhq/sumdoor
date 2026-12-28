import { expect, spyOn, test } from "bun:test";
import { inflateSync } from "node:zlib";

import { checkAttachment, MAX_ATTACHMENT_BYTES } from "../attachment-file";

// The 47 × 29 quadrants meet at (16, 16). The 4:2:2 scan restarts every two MCUs.
const photos = [
  [
    "444",
    Buffer.from(
      "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAIBAQIBAQICAgICAgICAwUDAwMDAwYEBAMFBwYHBwcGBwcICQsJCAgKCAcHCg0KCgsMDAwMBwkODw0MDgsMDAz/2wBDAQICAgMDAwYDAwYMCAcIDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAz/wAARCAAdAC8DAREAAhEBAxEB/8QAFwABAQEBAAAAAAAAAAAAAAAAAAkKCP/EABQQAQAAAAAAAAAAAAAAAAAAAAD/xAAXAQEBAQEAAAAAAAAAAAAAAAAACAoJ/8QAFBEBAAAAAAAAAAAAAAAAAAAAAP/aAAwDAQACEQMRAD8A4vSm7+AKUJbYVwAAE11SN1AClCW2FcAABBttMdWAGxRgDVQAAAx1t/iVwGxRgDVQAAA//9k=",
      "base64",
    ),
  ],
  [
    "422",
    Buffer.from(
      "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAIBAQIBAQICAgICAgICAwUDAwMDAwYEBAMFBwYHBwcGBwcICQsJCAgKCAcHCg0KCgsMDAwMBwkODw0MDgsMDAz/2wBDAQICAgMDAwYDAwYMCAcIDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAz/wAARCAAdAC8DASEAAhEBAxEB/8QAGAABAQEBAQAAAAAAAAAAAAAAAAkHCgj/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAGAEAAwEBAAAAAAAAAAAAAAAACAkKAAf/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/90ABAAC/9oADAMBAAIRAxEAPwDxeBTP8UoAtoV3/9DWAq8lNNcFIuof/9HWAq8lMGZ//9KOYf45W7FBAGKh/9OxAn/dUcdYv8Cu/9SxAn/dUBmf/9k=",
      "base64",
    ),
  ],
  [
    "420",
    Buffer.from(
      "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAIBAQIBAQICAgICAgICAwUDAwMDAwYEBAMFBwYHBwcGBwcICQsJCAgKCAcHCg0KCgsMDAwMBwkODw0MDgsMDAz/2wBDAQICAgMDAwYDAwYMCAcIDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAz/wAARCAAdAC8DASIAAhEBAxEB/8QAFwABAQEBAAAAAAAAAAAAAAAAAAkICv/EABQQAQAAAAAAAAAAAAAAAAAAAAD/xAAXAQADAQAAAAAAAAAAAAAAAAAACAoJ/8QAFBEBAAAAAAAAAAAAAAAAAAAAAP/aAAwDAQACEQMRAD8AxeAVNv4pQAVtCuAAINgLTGrDsUAQBmoAAH//2Q==",
      "base64",
    ),
  ],
  [
    "progressive",
    Buffer.from(
      "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAIBAQIBAQICAgICAgICAwUDAwMDAwYEBAMFBwYHBwcGBwcICQsJCAgKCAcHCg0KCgsMDAwMBwkODw0MDgsMDAz/2wBDAQICAgMDAwYDAwYMCAcIDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAz/wgARCAAdAC8DASIAAhEBAxEB/8QAFwABAQEBAAAAAAAAAAAAAAAAAAgHCf/EABcBAAMBAAAAAAAAAAAAAAAAAAAHCQj/2gAMAwEAAhADEAAAAcXCp39SgVsKwCDRabVnYoQBagB//8QAFBABAAAAAAAAAAAAAAAAAAAAQP/aAAgBAQABBQJH/8QAFBEBAAAAAAAAAAAAAAAAAAAAIP/aAAgBAwEBPwFf/8QAFBEBAAAAAAAAAAAAAAAAAAAAIP/aAAgBAgEBPwFf/8QAFBABAAAAAAAAAAAAAAAAAAAAQP/aAAgBAQAGPwJH/8QAFBABAAAAAAAAAAAAAAAAAAAAQP/aAAgBAQABPyFH/9oADAMBAAIAAwAAABAAAAAAD//EABQRAQAAAAAAAAAAAAAAAAAAACD/2gAIAQMBAT8QX//EABQRAQAAAAAAAAAAAAAAAAAAACD/2gAIAQIBAT8QX//EABQQAQAAAAAAAAAAAAAAAAAAAED/2gAIAQEAAT8QR//Z",
      "base64",
    ),
  ],
] as const;

function exif(value: number, order: "II" | "MM") {
  const tiff =
    order === "II"
      ? Buffer.from("49492a0008000000010012010300010000000000000000000000", "hex")
      : Buffer.from("4d4d002a00000008000101120003000000010000000000000000", "hex");
  tiff[order === "II" ? 18 : 19] = value;
  return Buffer.concat([Buffer.from("Exif\0\0"), tiff]);
}

function segment(code: number, data: Buffer) {
  const header = Buffer.from([0xff, code, 0, 0]);
  header.writeUInt16BE(data.length + 2, 2);
  return Buffer.concat([header, data]);
}

function tagged(photo: Buffer, metadata: Buffer) {
  return Buffer.concat([
    photo.subarray(0, 2),
    segment(0xe1, metadata),
    segment(0xfe, Buffer.from("private")),
    photo.subarray(2),
  ]);
}

async function checkPixels(bytes: Buffer, expected: string, splitX: number, splitY: number) {
  const image = new Bun.Image(bytes, { autoOrient: false });
  const png = await image.png({ compressionLevel: 0 }).buffer();
  const { width, height } = image;
  // These tiny uncompressed PNGs have one IDAT with unfiltered RGBA rows.
  const start = png.indexOf("IDAT");
  const rows = inflateSync(png.subarray(start + 4, start + 4 + png.readUInt32BE(start - 4)));
  const stride = 1 + width * 4;
  expect(rows.length).toBe(height * stride);
  function colour(x: number, y: number) {
    expect(rows[y * stride]).toBe(0);
    const at = y * stride + 1 + x * 4;
    const r = rows.readUInt8(at) > 128;
    const g = rows.readUInt8(at + 1) > 128;
    const b = rows.readUInt8(at + 2) > 128;
    if (r && g && !b) return "Y";
    if (r && !g && !b) return "R";
    if (!r && g && !b) return "G";
    if (!r && !g && b) return "B";
    throw new Error(`unexpected colour at (${x}, ${y})`);
  }
  const corners = (left: number, top: number, right: number, bottom: number) =>
    colour(left, top) + colour(right, top) + colour(left, bottom) + colour(right, bottom);
  expect(corners(0, 0, width - 1, height - 1)).toBe(expected);
  // Catch shifts from moving a partial MCU to the leading edge.
  expect(corners(splitX - 3, splitY - 3, splitX + 2, splitY + 2)).toBe(expected);
}

for (const [sampling, photo] of photos) {
  for (const order of ["II", "MM"] as const) {
    test.each([
      [1, "RGBY", 16, 16],
      [2, "GRYB", 31, 16],
      [3, "YBGR", 31, 13],
      [4, "BYRG", 16, 13],
      [5, "RBGY", 16, 16],
      [6, "BRYG", 13, 16],
      [7, "YGBR", 13, 31],
      [8, "GYRB", 16, 31],
    ] as const)(
      `JPEG ${sampling} ${order} orientation %i`,
      async (orientation, expected, splitX, splitY) => {
        const file = await checkAttachment(tagged(photo, exif(orientation, order)));
        if (!file) throw new Error("expected a JPEG");
        expect(file.ext).toBe("jpg");
        expect(file.mediaType).toBe("image/jpeg");
        const { bytes } = file;
        const { width, height } = await new Bun.Image(bytes).metadata();
        expect([width, height]).toEqual(orientation < 5 ? [47, 29] : [29, 47]);
        await checkPixels(bytes, expected, splitX, splitY);
        if (orientation === 1) expect(bytes.equals(photo)).toBe(true);
        else expect(bytes.toString("latin1")).not.toMatch(/\xff[\xe0-\xef\xfe]/);
        expect(bytes.includes("Exif")).toBe(false);
        expect((await checkAttachment(bytes))?.bytes.equals(bytes)).toBe(true);
      },
    );
  }
}

const photo = photos[2][1];

test("an APP1 after another marker can hold a second IFD0 field at a non-default offset", async () => {
  const metadata = Buffer.concat([
    Buffer.from("Exif\0\0"),
    Buffer.from("4d4d002a0000000c0000000000020100000300000001002f0000", "hex"),
    exif(6, "MM").subarray(16),
  ]);
  const input = tagged(tagged(photo, metadata), Buffer.from("XMP"));
  const file = await checkAttachment(input);
  if (!file) throw new Error("expected a JPEG");
  await checkPixels(file.bytes, "BRYG", 13, 16);
});

test("absent, upright and invalid EXIF leave the JPEG byte-identical without decode", async () => {
  const valid = exif(6, "MM");
  const invalid = [
    ...Array.from({ length: valid.length }, (_, end) => valid.subarray(0, end)),
    exif(0, "II"),
    exif(9, "MM"),
    Buffer.from("not EXIF"),
  ];
  for (const [offset, value] of [
    [6, 0],
    [9, 43],
    [13, 7],
    [10, 255],
    [14, 255],
    [17, 0x13],
    [19, 4],
    [23, 2],
  ] as const) {
    const malformed = Buffer.from(valid);
    malformed[offset] = value;
    invalid.push(malformed);
  }
  const decode = spyOn(Bun.Image.prototype, "buffer");
  try {
    for (const input of [
      photo,
      ...[exif(1, "II"), ...invalid].map((data) => tagged(photo, data)),
    ]) {
      expect((await checkAttachment(input))?.bytes.equals(photo)).toBe(true);
    }
    expect(decode).not.toHaveBeenCalled();
  } finally {
    decode.mockRestore();
  }
});

test("oriented JPEG size and dimension limits apply before decode", async () => {
  const input = tagged(photo, exif(6, "II"));
  const frame = input.indexOf(Buffer.from([0xff, 0xc0]));
  const decode = spyOn(Bun.Image.prototype, "buffer");
  try {
    for (const [width, height] of [
      [8193, 1],
      [1, 8193],
      [8000, 4001],
    ] as const) {
      const oversized = Buffer.from(input);
      oversized.writeUInt16BE(height, frame + 5);
      oversized.writeUInt16BE(width, frame + 7);
      expect(await checkAttachment(oversized)).toBeNull();
    }
    expect(await checkAttachment(Buffer.concat([input], MAX_ATTACHMENT_BYTES + 1))).toBeNull();
    expect(decode).not.toHaveBeenCalled();
  } finally {
    decode.mockRestore();
  }
});

test("only one transform runs at a time and a codec failure releases the next one", async () => {
  const input = tagged(photo, exif(2, "II"));
  const first = Promise.withResolvers<Buffer>();
  const decode = spyOn(Bun.Image.prototype, "buffer").mockReturnValueOnce(first.promise);
  try {
    const failed = checkAttachment(input);
    const next = checkAttachment(input);
    await Promise.resolve();
    expect(decode).toHaveBeenCalledTimes(1);
    first.reject(new Error("decode failed"));
    expect(await failed).toBeNull();
    expect((await next)?.ext).toBe("jpg");
    expect(decode).toHaveBeenCalledTimes(2);
  } finally {
    first.resolve(photo);
    decode.mockRestore();
  }
});

test("recheck the encoded JPEG structure, dimensions and metadata before storage", async () => {
  const input = tagged(photo, exif(2, "II"));
  const encode = spyOn(Bun.Image.prototype, "buffer");
  try {
    encode.mockResolvedValueOnce(photo.subarray(0, -1));
    expect(await checkAttachment(input)).toBeNull();
    encode.mockResolvedValueOnce(photo);
    expect(await checkAttachment(tagged(photo, exif(6, "II")))).toBeNull();
    encode.mockResolvedValueOnce(input);
    const file = await checkAttachment(input);
    if (!file) throw new Error("expected a JPEG");
    expect(file.bytes.toString("latin1")).not.toMatch(/\xff[\xe0-\xef\xfe]/);
  } finally {
    encode.mockRestore();
  }
});

// The last of the ten progressive scans refines zero AC coefficients. Each band has the same EOB run.
function progressiveScans(count: number) {
  const original = photos[3][1];
  const last = original.lastIndexOf(Buffer.from([0xff, 0xda]));
  const bandCount = count - 9;
  const bands = Array.from({ length: bandCount }, (_, i) => {
    const scan = Buffer.from(original.subarray(last, -2));
    scan[7] = i + 1;
    scan[8] = i + 1 === bandCount ? 63 : i + 1;
    return scan;
  });
  return Buffer.concat([original.subarray(0, last), ...bands, original.subarray(-2)]);
}

function sequentialScans(count: number) {
  const start = photo.indexOf(Buffer.from([0xff, 0xda]));
  const scan = photo.subarray(start, -2);
  return Buffer.concat([
    photo.subarray(0, start),
    ...Array.from({ length: count }, () => scan),
    photo.subarray(-2),
  ]);
}

test.each([
  ["progressive", progressiveScans, 64],
  ["sequential", sequentialScans, 4],
] as const)("reject %s JPEGs above the scan limit before decode", async (_, scans, limit) => {
  expect((await checkAttachment(scans(limit)))?.ext).toBe("jpg");
  const input = tagged(scans(limit + 1), exif(6, "II"));
  const decode = spyOn(Bun.Image.prototype, "buffer");
  try {
    const file = await checkAttachment(input);
    expect({ accepted: !!file, calls: decode.mock.calls.length }).toEqual({
      accepted: false,
      calls: 0,
    });
    expect(file).toBeNull();
    expect(await checkAttachment(scans(limit + 1))).toBeNull();
  } finally {
    decode.mockRestore();
  }
});

test("an oversized JPEG encode retries at lower quality and stores upright pixels", async () => {
  const input = tagged(photo, exif(6, "II"));
  const jpeg = spyOn(Bun.Image.prototype, "jpeg");
  const encode = spyOn(Bun.Image.prototype, "buffer").mockResolvedValueOnce(
    Buffer.alloc(MAX_ATTACHMENT_BYTES + 1),
  );
  try {
    const file = await checkAttachment(input);
    expect(file).not.toBeNull();
    if (!file) return;
    expect(jpeg.mock.calls).toEqual([[{ quality: 80 }], [{ quality: 65 }]]);
    expect(file.bytes.length).toBeLessThanOrEqual(MAX_ATTACHMENT_BYTES);
    expect(file.bytes.toString("latin1")).not.toMatch(/\xff[\xe0-\xef\xfe]/);
    expect(await new Bun.Image(file.bytes).metadata()).toMatchObject({ width: 29, height: 47 });
    await checkPixels(file.bytes, "BRYG", 13, 16);
  } finally {
    encode.mockRestore();
    jpeg.mockRestore();
  }
});

test("reject a JPEG when all three quality levels exceed the byte limit", async () => {
  const jpeg = spyOn(Bun.Image.prototype, "jpeg");
  const encode = spyOn(Bun.Image.prototype, "buffer").mockResolvedValue(
    Buffer.alloc(MAX_ATTACHMENT_BYTES + 1),
  );
  try {
    expect(await checkAttachment(tagged(photo, exif(6, "II")))).toBeNull();
    expect(jpeg.mock.calls).toEqual([[{ quality: 80 }], [{ quality: 65 }], [{ quality: 50 }]]);
    expect(encode).toHaveBeenCalledTimes(3);
  } finally {
    encode.mockRestore();
    jpeg.mockRestore();
  }
});

// The same four quadrants in YCCK. Adobe APP14 declares colour transform 2.
const ycck = Buffer.from(
  "/9j/7gAOQWRvYmUAZAAAAAAC/9sAQwABAQEBAQEBAQEBAQEBAQECAQEBAQECAQEBAgICAgICAgICAwMEAwMDAwMCAgMEAwMEBAQEBAIDBQUEBAUEBAQE/8AAFAgAHQAvBAERAAIRAAMRAAQRAP/EABcAAQEBAQAAAAAAAAAAAAAAAAALCQr/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/9oADgQBAAIAAwAEAAA/ANkGrCf+7+ABzbtSF1AAAAAdJDLdCvABzbtSF1AAAAAd4CK+5TwAR31/hluAAAALECAO1IABHfX+GW4AAAA//9k=",
  "base64",
);

test("Adobe APP14 guides YCCK decode but never reaches storage", async () => {
  const input = Buffer.concat([
    ycck.subarray(0, 18),
    segment(0xe1, exif(6, "II")),
    ycck.subarray(18),
  ]);
  const file = await checkAttachment(input);
  if (!file) throw new Error("expected a JPEG");
  expect(file.bytes.toString("latin1")).not.toMatch(/\xff[\xe0-\xef\xfe]/);
  await checkPixels(file.bytes, "BRYG", 13, 16);
});

test("upright JPEGs still discard Adobe APP14 without a decode", async () => {
  const stripped = Buffer.concat([ycck.subarray(0, 2), ycck.subarray(18)]);
  for (const input of [ycck, tagged(ycck, exif(1, "II"))]) {
    expect((await checkAttachment(input))?.bytes.equals(stripped)).toBe(true);
  }
});

test("a queued transform waits for its slot before it copies the JPEG", async () => {
  const input = tagged(photo, exif(6, "II"));
  const first = Promise.withResolvers<Buffer>();
  const decode = spyOn(Bun.Image.prototype, "buffer").mockReturnValueOnce(first.promise);
  try {
    const active = checkAttachment(tagged(photo, exif(2, "II")));
    await Promise.resolve();
    expect(decode).toHaveBeenCalledTimes(1);
    const allocate = spyOn(Buffer, "allocUnsafe");
    try {
      const queued = checkAttachment(input);
      const copies = allocate.mock.calls.filter(([size]) => size === input.length).length;
      first.resolve(photo);
      await active;
      expect((await queued)?.ext).toBe("jpg");
      expect(copies).toBe(0);
    } finally {
      allocate.mockRestore();
    }
  } finally {
    first.resolve(photo);
    decode.mockRestore();
  }
});

test("ignore EXIF orientation after the first JPEG scan", async () => {
  const input = Buffer.concat([
    photo.subarray(0, -2),
    segment(0xe1, exif(6, "II")),
    photo.subarray(-2),
  ]);
  const decode = spyOn(Bun.Image.prototype, "buffer");
  try {
    expect((await checkAttachment(input))?.bytes.equals(photo)).toBe(true);
    expect(decode).not.toHaveBeenCalled();
  } finally {
    decode.mockRestore();
  }
});

test.each([1, 6])(
  "reject duplicate JPEG frames before decode for orientation %i",
  async (orientation) => {
    const start = photo.indexOf(Buffer.from([0xff, 0xc0]));
    const frame = photo.subarray(start, start + 2 + photo.readUInt16BE(start + 2));
    const duplicate = Buffer.concat([photo.subarray(0, start), frame, photo.subarray(start)]);
    const decode = spyOn(Bun.Image.prototype, "buffer");
    try {
      const file = await checkAttachment(tagged(duplicate, exif(orientation, "II")));
      expect(decode).not.toHaveBeenCalled();
      expect(file).toBeNull();
    } finally {
      decode.mockRestore();
    }
  },
);
