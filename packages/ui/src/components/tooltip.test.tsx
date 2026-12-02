import { describe, expect, test } from "bun:test";

import { renderToStaticMarkup } from "react-dom/server";

import { Tooltip, TooltipContent, TooltipTrigger } from "./tooltip";

describe("Tooltip", () => {
  test("positions the arrow on all four popover sides without capturing pointer events", () => {
    const markup = renderToStaticMarkup(
      <Tooltip open>
        <TooltipTrigger>Help</TooltipTrigger>
        <TooltipContent>Details</TooltipContent>
      </Tooltip>,
    );
    expect(markup).toContain("pointer-events-none");
    expect(markup).toContain("data-[side=top]:-bottom-1");
    expect(markup).toContain("data-[side=bottom]:-top-1");
    expect(markup).toContain("data-[side=left]:-right-1");
    expect(markup).toContain("data-[side=right]:-left-1");
  });
});
