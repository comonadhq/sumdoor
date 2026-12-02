import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { buildBrandAssets } from "../../../../tooling/brand/render-assets";
import { BRAND_SURFACE_LIGHT } from "../../brand/palette";
import { loadTokens, REPO_ROOT, resolveTheme } from "../styles/tokens";
import { BRAND_PUBLIC_FILES } from "./spec";

function pngDimensions(bytes: Uint8Array): { readonly width: number; readonly height: number } {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return { width: view.getUint32(16), height: view.getUint32(20) };
}

function icoSizes(bytes: Uint8Array): number[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const count = view.getUint16(4, true);
  const sizes: number[] = [];
  for (let i = 0; i < count; i += 1) {
    const raw = bytes[6 + i * 16] ?? 0;
    sizes.push(raw === 0 ? 256 : raw);
  }
  return sizes;
}

describe("brand static assets and dashboard/website parity (ADR 0007 D6 and D7) [control:brand-assets]", () => {
  test("every required brand asset exists in dashboard and website, matches byte-for-byte, and matches the deterministic renderer", () => {
    const expected = buildBrandAssets();
    expect([...expected.keys()].sort()).toEqual([...BRAND_PUBLIC_FILES].sort());

    for (const relPath of BRAND_PUBLIC_FILES) {
      const dashFile = join(REPO_ROOT, "apps/dashboard/public", relPath);
      const webFile = join(REPO_ROOT, "apps/website/public", relPath);
      expect(existsSync(dashFile)).toBe(true);
      expect(existsSync(webFile)).toBe(true);

      const dashBytes = readFileSync(dashFile);
      const webBytes = readFileSync(webFile);
      const rendered = expected.get(relPath);
      expect(rendered).toBeDefined();
      expect(Buffer.compare(dashBytes, webBytes)).toBe(0);
      if (rendered !== undefined) {
        expect(Buffer.compare(dashBytes, Buffer.from(rendered))).toBe(0);
      }
    }
  });

  test("favicon.ico contains 16x16 and 32x32 icons and PNGs have exact dimensions", () => {
    const pub = join(REPO_ROOT, "apps/dashboard/public");
    expect(icoSizes(readFileSync(join(pub, "favicon.ico")))).toEqual([16, 32]);
    expect(pngDimensions(readFileSync(join(pub, "apple-icon.png")))).toEqual({
      width: 180,
      height: 180,
    });
    expect(pngDimensions(readFileSync(join(pub, "brand/icon-192.png")))).toEqual({
      width: 192,
      height: 192,
    });
    expect(pngDimensions(readFileSync(join(pub, "brand/icon-512.png")))).toEqual({
      width: 512,
      height: 512,
    });
    expect(pngDimensions(readFileSync(join(pub, "brand/email-mark-1x.png")))).toEqual({
      width: 24,
      height: 24,
    });
    expect(pngDimensions(readFileSync(join(pub, "brand/email-mark-2x.png")))).toEqual({
      width: 48,
      height: 48,
    });
  });

  test("icon.svg and icon-dark.svg mirror light and dark foreground/background tokens from globals.css", () => {
    const sheet = loadTokens();
    const light = resolveTheme(sheet, "light");
    const dark = resolveTheme(sheet, "dark");
    expect(light.ok && dark.ok).toBe(true);
    if (!light.ok || !dark.ok) return;

    const lightSvg = readFileSync(join(REPO_ROOT, "apps/dashboard/public/icon.svg"), "utf8");
    const darkSvg = readFileSync(join(REPO_ROOT, "apps/dashboard/public/icon-dark.svg"), "utf8");
    expect(lightSvg).toContain(`fill="${light.values.get("--foreground")}"`);
    expect(lightSvg).toContain(`stroke="${light.values.get("--background")}"`);
    expect(darkSvg).toContain(`fill="${dark.values.get("--foreground")}"`);
    expect(darkSvg).toContain(`stroke="${dark.values.get("--background")}"`);
    expect(BRAND_SURFACE_LIGHT).toEqual({
      background: light.values.get("--background") ?? "",
      foreground: light.values.get("--foreground") ?? "",
      mutedForeground: light.values.get("--muted-foreground") ?? "",
      border: light.values.get("--border") ?? "",
    });
  });
});
