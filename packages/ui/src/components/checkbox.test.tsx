import { describe, expect, test } from "bun:test";

import { renderToStaticMarkup } from "react-dom/server";

import { Checkbox } from "./checkbox";

describe("Checkbox", () => {
  test("renders a minus icon when indeterminate and a check icon when checked", () => {
    const indeterminateMarkup = renderToStaticMarkup(<Checkbox checked="indeterminate" />);
    expect(indeterminateMarkup).toContain("lucide-minus");
    expect(indeterminateMarkup).not.toContain("lucide-check");

    const checkedMarkup = renderToStaticMarkup(<Checkbox checked={true} />);
    expect(checkedMarkup).toContain("lucide-check");
    expect(checkedMarkup).not.toContain("lucide-minus");
  });
});
