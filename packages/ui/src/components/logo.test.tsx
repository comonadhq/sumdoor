import { describe, expect, test } from "bun:test";

import { renderToStaticMarkup } from "react-dom/server";

import { BRAND_RULES, Lockup, Mark, MARK_SVG_PATH, Wordmark } from "../brand";

describe("Brand components Mark, Wordmark, Lockup (DZ-90) [control:brand-components]", () => {
  test("Mark renders exact DZ-90 geometry with token classes, accessible role, and 16px floor", () => {
    const html = renderToStaticMarkup(<Mark size={24} />);
    expect(html).toContain('viewBox="0 0 24 24"');
    expect(html).toContain(`rx="${BRAND_RULES.cornerRadiusUnits}"`);
    expect(html).toContain(`d="${MARK_SVG_PATH}"`);
    expect(html).toContain('stroke-width="2.25"');
    expect(html).toContain('stroke-linecap="square"');
    expect(html).toContain('class="fill-foreground"');
    expect(html).toContain('class="stroke-background"');
    expect(html).toContain('role="img"');
    expect(html).toMatch(/aria-label="Sumdoor"/);

    const clamped = renderToStaticMarkup(<Mark size={8} />);
    expect(clamped).toContain(`width="${BRAND_RULES.minMarkPx}"`);
    expect(clamped).toContain(`height="${BRAND_RULES.minMarkPx}"`);

    const decorative = renderToStaticMarkup(<Mark decorative />);
    expect(decorative).toContain('aria-hidden="true"');
    expect(decorative).not.toContain('role="img"');
  });

  test("Wordmark and Lockup render lowercase sumdoor in Geist Sans semibold ink without duplicate accessible names", () => {
    const wordmark = renderToStaticMarkup(<Wordmark />);
    expect(wordmark).toContain(">sumdoor<");
    expect(wordmark).toContain('role="img"');
    expect(wordmark).toMatch(/aria-label="Sumdoor"/);
    expect(wordmark).toContain("font-semibold");
    expect(wordmark).toContain("tracking-[-0.04em]");
    expect(wordmark).toContain("text-foreground");

    const lockup = renderToStaticMarkup(<Lockup />);
    expect(lockup).toContain('data-slot="brand-lockup"');
    expect(lockup).toContain('aria-hidden="true"');
    expect(lockup).toContain(">sumdoor<");
    expect(lockup).toContain("gap-2");
    expect(lockup).toContain("h-6");
  });
});
