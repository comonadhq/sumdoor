import { describe, expect, test } from "bun:test";

import { CLI_WORDMARK, formatBanner } from "./brand";
import { formatBanner as formatBannerFromUi } from "./ui/banner";

describe("CLI brand banner (DZ-90) [control:brand-cli]", () => {
  test("prints plain lowercase sumdoor with no ANSI escapes on an interactive TTY", () => {
    const out = formatBanner({ json: false, isTTY: true });
    expect(out).toBe(`${CLI_WORDMARK}\n`);
    expect(out).toBe("sumdoor\n");
    expect(out.includes("\u001b")).toBe(false);
    expect(formatBannerFromUi({ json: false, isTTY: true })).toBe(out);
  });

  test("suppresses the banner when --json is set or stdout is not a TTY (including undefined)", () => {
    expect(formatBanner()).toBe("");
    expect(formatBanner({ json: false, isTTY: undefined })).toBe("");
    expect(formatBanner({ json: true, isTTY: true })).toBe("");
    expect(formatBanner({ json: false, isTTY: false })).toBe("");
    expect(formatBanner({ json: true, isTTY: false })).toBe("");
  });
});
