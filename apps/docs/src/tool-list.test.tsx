import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { createServerTranslator, SOURCE_LOCALE } from "@sumdoor/i18n";
import { renderToStaticMarkup } from "react-dom/server";

import { checkCopyLiterals } from "../../../tooling/lint/copy-literals";
import { inventory } from "./lib/inventory";
import { ToolList } from "./tool-list";

test("[control:S9-COUNT] the status uses the number of tools shown", () => {
  const statuses = [0, 1, 2, 92].map((size) => {
    const html = renderToStaticMarkup(<ToolList tools={inventory.slice(0, size)} />);
    return html.match(/<p role="status"[^>]*>([^<]+)<\/p>/)?.[1];
  });
  expect(statuses).toEqual([
    "Showing 0 tools out of 0",
    "Showing 1 tool out of 1",
    "Showing 2 tools out of 2",
    "Showing 92 tools out of 92",
  ]);
});

test("[control:S9-COPY] the search prompt and tool flags use the docs catalogue", () => {
  const t = createServerTranslator({ locale: SOURCE_LOCALE, namespace: "docs" });
  const tools = inventory.filter((tool) =>
    ["reports_sankey", "duplicates_merge"].includes(tool.name),
  );
  const html = renderToStaticMarkup(<ToolList tools={tools} />);
  expect(html).toContain(t("tools.search"));
  for (const tool of tools) {
    expect(html).toContain(
      t("tools.flags", {
        readOnly: String(tool.readOnly),
        confirm: String(tool.confirm),
        destructive: String(tool.destructive),
      }),
    );
  }
});

test("[control:S9-LITERALS] the developer reference has no literal JSX copy", () => {
  const paths = [
    "tool-list.tsx",
    "mdx-components.tsx",
    "app/(docs)/[[...slug]]/page.tsx",
    "app/developers/rest/page.tsx",
    "app/developers/rest/scalar.tsx",
  ];
  const problems = paths.flatMap((path) =>
    checkCopyLiterals(path, readFileSync(join(import.meta.dir, path), "utf8")),
  );
  expect(problems).toEqual([]);
});
