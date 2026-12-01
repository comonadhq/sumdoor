// Source: docs/product/design-system.md §6 (DZ-90: plain word "sumdoor" in terminal default colour; no banner when --json or no TTY).
export const CLI_WORDMARK = "sumdoor";

export type BannerOptions = Readonly<{
  readonly json?: boolean;
  readonly isTTY?: boolean | undefined;
}>;

export function formatBanner(options: BannerOptions = {}): string {
  if (options.json === true) return "";
  if (options.isTTY !== true) return "";
  return `${CLI_WORDMARK}\n`;
}
