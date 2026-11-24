import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { StatusChip } from "./status-chip";

test("[control:ui-words] blank words are refused and warning remains washed in quiet rows", () => {
  expect(() => renderToStaticMarkup(<StatusChip word="  " variant="info" />)).toThrow("word");
  expect(
    renderToStaticMarkup(<StatusChip word="Posted" variant="positive" tone="quiet" />),
  ).toContain("text-positive-ink");
  expect(
    renderToStaticMarkup(<StatusChip word="Partial" variant="warning" tone="quiet" />),
  ).toContain("bg-warning-soft");
  expect(renderToStaticMarkup(<StatusChip word="Updating" variant="info" />)).toContain(
    ">Updating</span>",
  );
});
