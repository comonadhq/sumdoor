import { describe, expect, test } from "bun:test";

import { renderToStaticMarkup } from "react-dom/server";

import { ScrollArea } from "./scroll-area";

describe("ScrollArea and ScrollBar", () => {
  test("keys scrollbar visibility solely on data-visible and omits h-full so vertical tracks respect core bottom offset", () => {
    const markup = renderToStaticMarkup(
      <ScrollArea type="scroll">
        <div>Row</div>
      </ScrollArea>,
    );
    expect(markup).toContain("data-visible:visible");
    expect(markup).not.toContain("data-hovering:visible");
    expect(markup).not.toContain("data-scrolling:visible");
    expect(markup).not.toMatch(/data-slot="scroll-area-scrollbar"[^>]*class="[^"]*\bh-full\b/);
  });
});
