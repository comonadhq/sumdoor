// Source: docs/product/design-system.md §6 (DZ-90, D61).
export const MARK_SVG_PATH = "M8 17.5V11a4 4 0 0 1 8 0v6.5";
export const FAVICON_16_ARCH_PATH = "M5 12V8a3 3 0 0 1 6 0v4";
export const WORDMARK_SVG_PATH =
  "M2 18V9.5h2.2v1.6c.6-1.1 1.7-1.9 3.3-1.9 2.3 0 3.7 1.5 3.7 4V18H8.9v-4.4c0-1.4-.7-2.3-2.1-2.3-1.5 0-2.5 1-2.5 2.7V18H2Zm12.4-4.2c0-2.9 1.9-4.7 4.6-4.7 2.8 0 4.5 1.8 4.5 4.7v.6h-6.8c.2 1.3 1.1 2.1 2.5 2.1 1.1 0 1.9-.5 2.2-1.3h2.1c-.4 1.9-2 3.1-4.3 3.1-2.9 0-4.8-1.8-4.8-4.5Zm2.4-1h4.5c-.2-1.2-1-2-2.2-2-1.3 0-2.1.8-2.3 2Zm8.8 1c0-2.9 1.9-4.7 4.6-4.7 2.2 0 3.9 1.2 4.3 3.2h-2.2c-.3-.9-1-1.4-2.1-1.4-1.5 0-2.3 1.1-2.3 2.9 0 1.8.8 2.9 2.3 2.9 1.1 0 1.8-.5 2.1-1.5h2.2c-.4 2-2.1 3.3-4.3 3.3-2.7 0-4.6-1.8-4.6-4.7ZM36.7 18V5.5H39v5.4c.6-1 1.7-1.7 3.2-1.7 2.3 0 3.7 1.5 3.7 4V18h-2.3v-4.4c0-1.4-.7-2.3-2.1-2.3-1.5 0-2.5 1-2.5 2.7V18h-2.3Z";
export const WORDMARK_TEXT = "nech";

export const BRAND_RULES = {
  markUnits: 24,
  cornerRadiusUnits: 6,
  archStrokeWidth: 2.25,
  faviconUnits: 16,
  faviconCornerRadius: 4,
  faviconArchStrokeWidth: 2,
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
