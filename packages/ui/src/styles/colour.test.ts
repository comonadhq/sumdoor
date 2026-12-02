import { describe, expect, test } from "bun:test";

import {
  composite,
  contrastRatio,
  oklabDistance,
  parseColour,
  relativeLuminance,
  toOklab,
} from "./colour";

const WHITE = { r: 255, g: 255, b: 255, alpha: 1 };
const BLACK = { r: 0, g: 0, b: 0, alpha: 1 };

describe("colour arithmetic", () => {
  test.each([
    ["#fff", { r: 255, g: 255, b: 255, alpha: 1 }],
    ["#B83737", { r: 184, g: 55, b: 55, alpha: 1 }],
    ["#11223380", { r: 17, g: 34, b: 51, alpha: 128 / 255 }],
    ["rgb(18 18 18)", { r: 18, g: 18, b: 18, alpha: 1 }],
    ["rgb(0 0 0 / 0.4)", { r: 0, g: 0, b: 0, alpha: 0.4 }],
    ["rgb(0 0 0 / 40%)", { r: 0, g: 0, b: 0, alpha: 0.4 }],
    ["var(--card)", undefined],
    ["#12345", undefined],
    ["rgb(256 0 0)", undefined],
  ])("parseColour(%p)", (text, expected) => {
    expect(parseColour(text)).toEqual(expected);
  });

  test("WCAG 2.x contrast: black on white is 21, #767676 on white is 4.54, in either order", () => {
    expect(contrastRatio(BLACK, WHITE)).toBe(21);
    expect(contrastRatio(WHITE, BLACK)).toBe(21);
    const grey = { r: 118, g: 118, b: 118, alpha: 1 };
    expect(contrastRatio(grey, WHITE)).toBeCloseTo(4.5422, 4);
  });

  test("a channel of 10 or less takes the linear segment: rgb(10 10 10) is Y 10/255/12.92, OKLab L its cube root", () => {
    const dark = { r: 10, g: 10, b: 10, alpha: 1 };
    expect(relativeLuminance(dark)).toBeCloseTo(0.0030352698, 9);
    expect(toOklab(dark).l).toBeCloseTo(0.14478796, 6);
  });

  test("a translucent ink is composited over its surface before it is measured", () => {
    const half = { r: 97, g: 97, b: 97, alpha: 0.5 };
    expect(composite(half, WHITE)).toEqual({ r: 176, g: 176, b: 176, alpha: 1 });
    expect(contrastRatio(half, WHITE)).toBeCloseTo(2.1687, 4);
  });

  test("OKLab: white is L 1, sRGB red is Ottosson's reference value, black to white is 1 apart", () => {
    const white = toOklab(WHITE);
    expect(white.l).toBeCloseTo(1, 6);
    expect(white.a).toBeCloseTo(0, 6);
    expect(white.b).toBeCloseTo(0, 6);
    const red = toOklab({ r: 255, g: 0, b: 0, alpha: 1 });
    expect(red.l).toBeCloseTo(0.627955, 5);
    expect(red.a).toBeCloseTo(0.224863, 5);
    expect(red.b).toBeCloseTo(0.125846, 5);
    expect(oklabDistance(BLACK, WHITE)).toBeCloseTo(1, 6);
  });
});
