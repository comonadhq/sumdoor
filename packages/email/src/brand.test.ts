import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { loadTokens, resolveTheme } from "../../ui/src/styles/tokens";
import { EMAIL_BRAND, EMAIL_MARK_1X_BASE64, EMAIL_MARK_2X_BASE64, EMAIL_TOKEN_MAP } from "./brand";

const REPO_ROOT = resolve(import.meta.dir, "../../..");

type TokenKey = keyof typeof EMAIL_TOKEN_MAP;
type ThemePalette = Readonly<Record<TokenKey, string>>;
type BrandPalette = Readonly<{ readonly light: ThemePalette; readonly dark: ThemePalette }>;

const TOKEN_ENTRIES: readonly (readonly [TokenKey, string])[] = [
  ["background", EMAIL_TOKEN_MAP.background],
  ["foreground", EMAIL_TOKEN_MAP.foreground],
  ["card", EMAIL_TOKEN_MAP.card],
  ["muted", EMAIL_TOKEN_MAP.muted],
  ["mutedForeground", EMAIL_TOKEN_MAP.mutedForeground],
  ["border", EMAIL_TOKEN_MAP.border],
  ["primary", EMAIL_TOKEN_MAP.primary],
  ["primaryForeground", EMAIL_TOKEN_MAP.primaryForeground],
  ["positiveInk", EMAIL_TOKEN_MAP.positiveInk],
  ["warningInk", EMAIL_TOKEN_MAP.warningInk],
  ["infoInk", EMAIL_TOKEN_MAP.infoInk],
  ["dangerInk", EMAIL_TOKEN_MAP.dangerInk],
];

function readPngDimensions(bytes: Uint8Array): { readonly width: number; readonly height: number } {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return { width: view.getUint32(16), height: view.getUint32(20) };
}

function mirrorMismatches(
  palette: BrandPalette,
  lightValues: ReadonlyMap<string, string>,
  darkValues: ReadonlyMap<string, string>,
): string[] {
  const mismatches: string[] = [];
  for (const [key, token] of TOKEN_ENTRIES) {
    const expectedLight = lightValues.get(token);
    const expectedDark = darkValues.get(token);
    if (palette.light[key] !== expectedLight) {
      mismatches.push(`light.${key}: expected ${expectedLight}, got ${palette.light[key]}`);
    }
    if (palette.dark[key] !== expectedDark) {
      mismatches.push(`dark.${key}: expected ${expectedDark}, got ${palette.dark[key]}`);
    }
  }
  return mismatches;
}

describe("email brand mirror (ADR 0007 D1 and D6) [control:brand-email]", () => {
  test("every hex in packages/email/src/brand.ts matches globals.css in both themes, and a planted drift fails", () => {
    const sheet = loadTokens();
    const light = resolveTheme(sheet, "light");
    const dark = resolveTheme(sheet, "dark");
    expect(light.ok && dark.ok).toBe(true);
    if (!light.ok || !dark.ok) return;

    expect(mirrorMismatches(EMAIL_BRAND, light.values, dark.values)).toEqual([]);

    const drifted: BrandPalette = {
      light: { ...EMAIL_BRAND.light, foreground: "#000000" },
      dark: EMAIL_BRAND.dark,
    };
    expect(mirrorMismatches(drifted, light.values, dark.values)).toEqual([
      "light.foreground: expected #121212, got #000000",
    ]);
  });

  test("1x and 2x email mark PNGs are 24x24 and 48x48 and match apps/dashboard/public/brand/*", () => {
    const png1x = Buffer.from(EMAIL_MARK_1X_BASE64, "base64");
    const png2x = Buffer.from(EMAIL_MARK_2X_BASE64, "base64");
    expect(readPngDimensions(png1x)).toEqual({ width: 24, height: 24 });
    expect(readPngDimensions(png2x)).toEqual({ width: 48, height: 48 });

    const pub1x = readFileSync(resolve(REPO_ROOT, "apps/dashboard/public/brand/email-mark-1x.png"));
    const pub2x = readFileSync(resolve(REPO_ROOT, "apps/dashboard/public/brand/email-mark-2x.png"));
    expect(Buffer.compare(png1x, pub1x)).toBe(0);
    expect(Buffer.compare(png2x, pub2x)).toBe(0);
  });
});
