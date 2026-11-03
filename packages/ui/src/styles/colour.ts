export type Rgba = {
  readonly r: number;
  readonly g: number;
  readonly b: number;
  readonly alpha: number;
};
export type Oklab = { readonly l: number; readonly a: number; readonly b: number };

const HEX = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const RGB =
  /^rgb\(\s*(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)\s*(?:\/\s*(\d+(?:\.\d+)?)(%?)\s*)?\)$/i;

function fromHex(digits: string): Rgba {
  const long = digits.length <= 4 ? [...digits].map((digit) => digit + digit).join("") : digits;
  const channel = (index: number) => Number.parseInt(long.slice(index * 2, index * 2 + 2), 16);
  return {
    r: channel(0),
    g: channel(1),
    b: channel(2),
    alpha: long.length === 8 ? channel(3) / 255 : 1,
  };
}

export function parseColour(text: string): Rgba | undefined {
  const value = text.trim();
  const hex = HEX.exec(value);
  if (hex?.[1] !== undefined) return fromHex(hex[1]);
  const rgb = RGB.exec(value);
  if (rgb === null) return undefined;
  const [, r = "", g = "", b = "", alpha, percent] = rgb;
  const colour = {
    r: Number(r),
    g: Number(g),
    b: Number(b),
    alpha: alpha === undefined ? 1 : Number(alpha) / (percent === "%" ? 100 : 1),
  };
  const inRange = colour.r <= 255 && colour.g <= 255 && colour.b <= 255 && colour.alpha <= 1;
  return inRange ? colour : undefined;
}

export function composite(top: Rgba, bottom: Rgba): Rgba {
  const alpha = top.alpha + bottom.alpha * (1 - top.alpha);
  if (alpha === 0) return { r: 0, g: 0, b: 0, alpha: 0 };
  const mix = (over: number, under: number) =>
    (over * top.alpha + under * bottom.alpha * (1 - top.alpha)) / alpha;
  return { r: mix(top.r, bottom.r), g: mix(top.g, bottom.g), b: mix(top.b, bottom.b), alpha };
}

function wcagLinear(value: number): number {
  const c = value / 255;
  return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

export function relativeLuminance({ r, g, b }: Rgba): number {
  return 0.2126 * wcagLinear(r) + 0.7152 * wcagLinear(g) + 0.0722 * wcagLinear(b);
}

export function contrastRatio(ink: Rgba, surface: Rgba): number {
  const one = relativeLuminance(composite(ink, surface));
  const other = relativeLuminance(surface);
  return (Math.max(one, other) + 0.05) / (Math.min(one, other) + 0.05);
}

function srgbLinear(value: number): number {
  const c = value / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

export function toOklab({ r, g, b }: Rgba): Oklab {
  const [lr, lg, lb] = [srgbLinear(r), srgbLinear(g), srgbLinear(b)];
  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
  return {
    l: 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    a: 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    b: 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  };
}

export function oklabDistance(one: Rgba, other: Rgba): number {
  const a = toOklab(one);
  const b = toOklab(other);
  return Math.hypot(a.l - b.l, a.a - b.a, a.b - b.b);
}
