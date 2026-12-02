import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

import { TOKEN_GALLERY_ROWS } from "@sumdoor/ui/gallery/tokens";
import { buildTokenGallery, themeTokenNames } from "@sumdoor/ui/styles/gallery";
import { GLOBALS_CSS, loadTokens } from "@sumdoor/ui/styles/tokens";
import { renderToStaticMarkup } from "react-dom/server";

import { diffTokenSets, tokenNamesInGallery, TokenTable } from "./token-table";

describe("design-system token set-diff [control:gallery-gates]", () => {
  test("bundled gallery token table matches live globals.css values, contrast, and exact token set", () => {
    const css = readFileSync(GLOBALS_CSS, "utf8");
    const sheet = loadTokens();
    const expected = themeTokenNames(sheet);
    const liveRows = buildTokenGallery(css);

    expect(TOKEN_GALLERY_ROWS).toEqual(liveRows);
    expect(diffTokenSets(expected, tokenNamesInGallery(TOKEN_GALLERY_ROWS))).toEqual({
      missing: [],
      extra: [],
    });

    const html = renderToStaticMarkup(<TokenTable rows={TOKEN_GALLERY_ROWS} />);
    for (const token of expected) {
      expect(html).toContain(`data-token="${token}"`);
    }
  });

  test("planted omission fails the set-diff check naming the missing token", () => {
    const expected = themeTokenNames(loadTokens());
    const planted = TOKEN_GALLERY_ROWS.filter((row) => row.name !== "--band-fees");
    expect(diffTokenSets(expected, tokenNamesInGallery(planted))).toEqual({
      missing: ["--band-fees"],
      extra: [],
    });
  });
});
