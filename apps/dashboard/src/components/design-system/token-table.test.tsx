import { expect, test } from "bun:test";

import { TOKEN_GALLERY_ROWS } from "@sumdoor/ui/gallery/tokens";
import { renderToStaticMarkup } from "react-dom/server";

import { TokenTable } from "./token-table";

test("the scroll region of each token table has the name of its visible heading", () => {
  const rows = TOKEN_GALLERY_ROWS.filter(({ name }) =>
    ["--card", "--inflow", "--transfer"].includes(name),
  );
  const markup = renderToStaticMarkup(<TokenTable rows={rows} />);
  const headings = [...markup.matchAll(/<h3[^>]*>([^<]*)<\/h3>/g)].map((match) => match[1]);
  const regions = [
    ...markup.matchAll(/<div data-slot="table-container"[^>]* role="region" aria-label="([^"]*)"/g),
  ].map((match) => match[1]);
  expect(regions).toEqual(["Surfaces, text, borders (1)", "Money and flow (2)"]);
  expect(regions).toEqual(headings);
});
