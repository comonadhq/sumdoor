import { describe, expect, test } from "bun:test";

import { renderToStaticMarkup } from "react-dom/server";

import { CheckIcon, SearchIcon } from "./icons";

describe("the lucide icon map", () => {
  test("an icon in a row or a button is 16px with a 1.5 stroke, hidden from assistive tech", () => {
    expect(renderToStaticMarkup(<CheckIcon />)).toStartWith(
      '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-check" aria-hidden="true">',
    );
  });

  test("a navigation icon is 20px with the same 1.5 stroke", () => {
    expect(renderToStaticMarkup(<SearchIcon size="nav" />)).toStartWith(
      '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"',
    );
  });
});
