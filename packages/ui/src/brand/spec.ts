// Source: docs/product/design-system.md §6 (DZ-90, D61).
export const MARK_SVG_PATH = "M8 17.5V11a4 4 0 0 1 8 0v6.5";
export const WORDMARK_TEXT = "nech";

export const BRAND_RULES = {
  markUnits: 24,
  cornerRadiusUnits: 6,
  archStrokeWidth: 2.25,
  minMarkPx: 16,
  clearSpaceRatio: 0.5,
  lockupMarkPx: 24,
  lockupGapPx: 8,
  lockupWordPx: 22,
} as const;

export const BRAND_PUBLIC_FILES = [
  "favicon.ico",
  "icon.svg",
  "icon-dark.svg",
  "apple-icon.png",
  "brand/mark.svg",
  "brand/mark-dark.svg",
  "brand/wordmark.svg",
  "brand/icon-192.png",
  "brand/icon-512.png",
  "brand/email-mark-1x.png",
  "brand/email-mark-2x.png",
] as const;
