import { describe, expect, test } from "bun:test";

import { renderToStaticMarkup } from "react-dom/server";

import { Sheet, SheetContent, SheetTitle } from "./sheet";

describe("SheetContent", () => {
  test("merges a caller width class over the default full width without a side-selector override", () => {
    const markup = renderToStaticMarkup(
      <Sheet open side="left">
        <SheetContent className="w-72 p-0">
          <SheetTitle>Navigation</SheetTitle>
        </SheetContent>
      </Sheet>,
    );
    expect(markup).toContain("w-72");
    expect(markup).not.toContain("data-[side=left]:w-full");
    expect(markup).not.toContain(" w-full");
  });
});
