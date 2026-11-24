import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { buildTokenGallery, themeTokenNames } from "@nech/ui/styles/gallery";
import { GLOBALS_CSS, loadTokens } from "@nech/ui/styles/tokens";
import { renderToStaticMarkup } from "react-dom/server";
import { diffTokenSets, TokenTable, tokenNamesInGallery } from "./token-table";

describe("design-system token set-diff [control:gallery-gates]", () => {
  test("gallery lists every token declared in globals.css with no missing or extra entries", () => {
    const css = readFileSync(GLOBALS_CSS, "utf8");
    const sheet = loadTokens();
    const expected = themeTokenNames(sheet);
    const rows = buildTokenGallery(css);
    const actual = tokenNamesInGallery(rows);

    expect(diffTokenSets(expected, actual)).toEqual({ missing: [], extra: [] });

    const html = renderToStaticMarkup(<TokenTable rows={rows} />);
    for (const token of expected) {
      expect(html).toContain(`data-token="${token}"`);
    }
  });

  test("planted omission fails the set-diff check naming the missing token", () => {
    const css = readFileSync(GLOBALS_CSS, "utf8");
    const expected = themeTokenNames(loadTokens());
    const planted = buildTokenGallery(css).filter((row) => row.name !== "--band-fees");
    expect(diffTokenSets(expected, tokenNamesInGallery(planted))).toEqual({
      missing: ["--band-fees"],
      extra: [],
    });
  });
});
