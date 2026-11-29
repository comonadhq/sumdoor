import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { Toaster } from "./toaster";

describe("Toaster", () => {
  test("applies flex column gap and bottom-reverse stacking to the toast-list element", () => {
    const markup = renderToStaticMarkup(<Toaster />);

    expect(markup).toContain("[&amp;_[data-slot=toast-list]]:flex");
    expect(markup).toContain("[&amp;_[data-slot=toast-list]]:flex-col");
    expect(markup).toContain("[&amp;_[data-slot=toast-list]]:gap-2");
    expect(markup).toContain("data-[side=bottom]:[&amp;_[data-slot=toast-list]]:flex-col-reverse");
  });
});
