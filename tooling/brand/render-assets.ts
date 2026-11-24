import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { deflateSync } from "node:zlib";
import { BRAND_RULES, MARK_SVG_PATH } from "../../packages/ui/src/brand/spec";
import { loadTokens, REPO_ROOT, resolveTheme } from "../../packages/ui/src/styles/tokens";

type Rgb = readonly [number, number, number];

function parseHex(hex: string): Rgb {
  const clean = hex.trim().replace(/^#/, "");
  if (clean.length !== 6) throw new Error(`Expected 6-digit hex, got ${hex}`);
  return [
    Number.parseInt(clean.slice(0, 2), 16),
    Number.parseInt(clean.slice(2, 4), 16),
    Number.parseInt(clean.slice(4, 6), 16),
  ];
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    const byte = bytes[i] ?? 0;
    c = (CRC_TABLE[(c ^ byte) & 0xff] ?? 0) ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  for (let i = 0; i < 4; i += 1) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

function encodePng(width: number, height: number, rgba: Uint8Array): Uint8Array {
  const stride = width * 4 + 1;
  const raw = new Uint8Array(stride * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * stride] = 0;
    raw.set(rgba.subarray(y * width * 4, (y + 1) * width * 4), y * stride + 1);
  }
  const ihdr = new Uint8Array(13);
  const view = new DataView(ihdr.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  ihdr[8] = 8;
  ihdr[9] = 6;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const signature = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const chunks = [
    signature,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", new Uint8Array(deflateSync(raw, { level: 9 }))),
    pngChunk("IEND", new Uint8Array(0)),
  ];
  const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

function encodeIco(
  frames: readonly { readonly size: number; readonly png: Uint8Array }[],
): Uint8Array {
  const headerSize = 6 + frames.length * 16;
  const total = headerSize + frames.reduce((sum, frame) => sum + frame.png.length, 0);
  const out = new Uint8Array(total);
  const view = new DataView(out.buffer);
  view.setUint16(0, 0, true);
  view.setUint16(2, 1, true);
  view.setUint16(4, frames.length, true);
  let offset = headerSize;
  frames.forEach((frame, index) => {
    const entry = 6 + index * 16;
    out[entry] = frame.size >= 256 ? 0 : frame.size;
    out[entry + 1] = frame.size >= 256 ? 0 : frame.size;
    out[entry + 2] = 0;
    out[entry + 3] = 0;
    view.setUint16(entry + 4, 1, true);
    view.setUint16(entry + 6, 32, true);
    view.setUint32(entry + 8, frame.png.length, true);
    view.setUint32(entry + 12, offset, true);
    out.set(frame.png, offset);
    offset += frame.png.length;
  });
  return out;
}

function insideRoundedSquare(x: number, y: number, units: number, radius: number): boolean {
  if (x < 0 || y < 0 || x > units || y > units) return false;
  const rx = x < radius ? radius - x : x > units - radius ? x - (units - radius) : 0;
  const ry = y < radius ? radius - y : y > units - radius ? y - (units - radius) : 0;
  return rx * rx + ry * ry <= radius * radius;
}

// Source: docs/product/design-system.md §6 (DZ-90: 16-unit grid for 16px and 32px favicons).
function insideFaviconArch(x: number, y: number): boolean {
  if (y >= 8 && y <= 12 && ((x >= 4 && x <= 6) || (x >= 10 && x <= 12))) return true;
  if (y <= 8) {
    const dx = x - 8;
    const dy = y - 8;
    const distSq = dx * dx + dy * dy;
    return distSq >= 4 && distSq <= 16;
  }
  return false;
}

// Source: docs/product/design-system.md §6 (24-unit outline: M8 17.5V11a4 4 0 0 1 8 0v6.5, stroke 2.25, square caps).
function insideOutlineArch(x: number, y: number): boolean {
  const half = BRAND_RULES.archStrokeWidth / 2;
  const legBottom = 17.5 + half;
  if (y >= 11 && y <= legBottom && (Math.abs(x - 8) <= half || Math.abs(x - 16) <= half)) {
    return true;
  }
  if (y <= 11) {
    const dx = x - 12;
    const dy = y - 11;
    const dist = Math.hypot(dx, dy);
    return dist >= 4 - half && dist <= 4 + half;
  }
  return false;
}

function rasterizeMark(options: {
  readonly size: number;
  readonly fg: Rgb;
  readonly bg: Rgb;
  readonly grid: "favicon-16" | "outline-24";
}): Uint8Array {
  const { size, fg, bg, grid } = options;
  const units = grid === "favicon-16" ? 16 : BRAND_RULES.markUnits;
  const radius = grid === "favicon-16" ? 4 : BRAND_RULES.cornerRadiusUnits;
  const samples = 4;
  const rgba = new Uint8Array(size * size * 4);
  for (let py = 0; py < size; py += 1) {
    for (let px = 0; px < size; px += 1) {
      let rSum = 0;
      let gSum = 0;
      let bSum = 0;
      let aSum = 0;
      for (let sy = 0; sy < samples; sy += 1) {
        for (let sx = 0; sx < samples; sx += 1) {
          const ux = ((px + (sx + 0.5) / samples) / size) * units;
          const uy = ((py + (sy + 0.5) / samples) / size) * units;
          if (!insideRoundedSquare(ux, uy, units, radius)) continue;
          const inArch =
            grid === "favicon-16" ? insideFaviconArch(ux, uy) : insideOutlineArch(ux, uy);
          const [cr, cg, cb] = inArch ? bg : fg;
          rSum += cr;
          gSum += cg;
          bSum += cb;
          aSum += 1;
        }
      }
      const idx = (py * size + px) * 4;
      if (aSum > 0) {
        rgba[idx] = Math.round(rSum / aSum);
        rgba[idx + 1] = Math.round(gSum / aSum);
        rgba[idx + 2] = Math.round(bSum / aSum);
        rgba[idx + 3] = Math.round((aSum / (samples * samples)) * 255);
      }
    }
  }
  return encodePng(size, size, rgba);
}

function renderMarkSvg(fgHex: string, bgHex: string): string {
  return [
    '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" role="img" aria-label="Nech">',
    "  <title>Nech</title>",
    `  <rect width="24" height="24" rx="${BRAND_RULES.cornerRadiusUnits}" fill="${fgHex}" />`,
    `  <path d="${MARK_SVG_PATH}" stroke="${bgHex}" stroke-width="${BRAND_RULES.archStrokeWidth}" stroke-linecap="square" stroke-linejoin="miter" />`,
    "</svg>",
    "",
  ].join("\n");
}

function renderWordmarkSvg(fgHex: string): string {
  return [
    '<svg xmlns="http://www.w3.org/2000/svg" width="60" height="24" viewBox="0 0 60 24" fill="none" role="img" aria-label="Nech">',
    "  <title>Nech</title>",
    `  <path d="M2 18V9.5h2.2v1.6c.6-1.1 1.7-1.9 3.3-1.9 2.3 0 3.7 1.5 3.7 4V18H8.9v-4.4c0-1.4-.7-2.3-2.1-2.3-1.5 0-2.5 1-2.5 2.7V18H2Zm12.4-4.2c0-2.9 1.9-4.7 4.6-4.7 2.8 0 4.5 1.8 4.5 4.7v.6h-6.8c.2 1.3 1.1 2.1 2.5 2.1 1.1 0 1.9-.5 2.2-1.3h2.1c-.4 1.9-2 3.1-4.3 3.1-2.9 0-4.8-1.8-4.8-4.5Zm2.4-1h4.5c-.2-1.2-1-2-2.2-2-1.3 0-2.1.8-2.3 2Zm8.8 1c0-2.9 1.9-4.7 4.6-4.7 2.2 0 3.9 1.2 4.3 3.2h-2.2c-.3-.9-1-1.4-2.1-1.4-1.5 0-2.3 1.1-2.3 2.9 0 1.8.8 2.9 2.3 2.9 1.1 0 1.8-.5 2.1-1.5h2.2c-.4 2-2.1 3.3-4.3 3.3-2.7 0-4.6-1.8-4.6-4.7ZM36.7 18V5.5H39v5.4c.6-1 1.7-1.7 3.2-1.7 2.3 0 3.7 1.5 3.7 4V18h-2.3v-4.4c0-1.4-.7-2.3-2.1-2.3-1.5 0-2.5 1-2.5 2.7V18h-2.3Z" fill="${fgHex}" />`,
    "</svg>",
    "",
  ].join("\n");
}

export function buildBrandAssets(): ReadonlyMap<string, Uint8Array> {
  const sheet = loadTokens();
  const light = resolveTheme(sheet, "light");
  const dark = resolveTheme(sheet, "dark");
  if (!light.ok || !dark.ok) throw new Error("Failed to resolve theme tokens from globals.css");
  const lightFg = light.values.get("--foreground");
  const lightBg = light.values.get("--background");
  const darkFg = dark.values.get("--foreground");
  const darkBg = dark.values.get("--background");
  if (!lightFg || !lightBg || !darkFg || !darkBg) {
    throw new Error("Missing --foreground or --background in globals.css");
  }

  const encoder = new TextEncoder();
  const fgRgb = parseHex(lightFg);
  const bgRgb = parseHex(lightBg);

  const favicon16 = rasterizeMark({ size: 16, fg: fgRgb, bg: bgRgb, grid: "favicon-16" });
  const favicon32 = rasterizeMark({ size: 32, fg: fgRgb, bg: bgRgb, grid: "favicon-16" });
  const iconSvg = encoder.encode(renderMarkSvg(lightFg, lightBg));
  const iconDarkSvg = encoder.encode(renderMarkSvg(darkFg, darkBg));
  const wordmarkSvg = encoder.encode(renderWordmarkSvg(lightFg));

  return new Map<string, Uint8Array>([
    [
      "favicon.ico",
      encodeIco([
        { size: 16, png: favicon16 },
        { size: 32, png: favicon32 },
      ]),
    ],
    ["icon.svg", iconSvg],
    ["icon-dark.svg", iconDarkSvg],
    ["apple-icon.png", rasterizeMark({ size: 180, fg: fgRgb, bg: bgRgb, grid: "outline-24" })],
    ["brand/mark.svg", iconSvg],
    ["brand/mark-dark.svg", iconDarkSvg],
    ["brand/wordmark.svg", wordmarkSvg],
    ["brand/icon-192.png", rasterizeMark({ size: 192, fg: fgRgb, bg: bgRgb, grid: "outline-24" })],
    ["brand/icon-512.png", rasterizeMark({ size: 512, fg: fgRgb, bg: bgRgb, grid: "outline-24" })],
    [
      "brand/email-mark-1x.png",
      rasterizeMark({ size: 24, fg: fgRgb, bg: bgRgb, grid: "outline-24" }),
    ],
    [
      "brand/email-mark-2x.png",
      rasterizeMark({ size: 48, fg: fgRgb, bg: bgRgb, grid: "outline-24" }),
    ],
  ]);
}

if (import.meta.main) {
  const assets = buildBrandAssets();
  const targets = ["apps/dashboard/public", "apps/website/public"] as const;
  for (const target of targets) {
    for (const [relPath, bytes] of assets) {
      const dest = join(REPO_ROOT, target, relPath);
      mkdirSync(dirname(dest), { recursive: true });
      writeFileSync(dest, bytes);
    }
  }
  const png1x = assets.get("brand/email-mark-1x.png");
  const png2x = assets.get("brand/email-mark-2x.png");
  console.log(
    `brand: wrote ${assets.size} assets to ${targets.join(", ")} (email 1x=${png1x?.length ?? 0}B, 2x=${png2x?.length ?? 0}B)`,
  );
}
