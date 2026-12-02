import { expect, test } from "bun:test";

import { renderToStaticMarkup } from "react-dom/server";

import { StatusChip } from "./status-chip";

test("[control:ui-words] blank words are refused and warning remains washed in quiet rows", () => {
  expect(() => renderToStaticMarkup(<StatusChip word="  " variant="info" />)).toThrow("word");
  const quietPositive = renderToStaticMarkup(
    <StatusChip word="Posted" variant="positive" tone="quiet" />,
  );
  expect(quietPositive).toContain("text-positive-ink");
  expect(quietPositive).not.toContain("bg-positive-soft");
  expect(quietPositive).not.toContain("px-2");
  const quietNeutral = renderToStaticMarkup(
    <StatusChip word="Draft" variant="neutral" tone="quiet" />,
  );
  expect(quietNeutral).toContain("text-neutral-ink");
  expect(quietNeutral).not.toContain("bg-neutral-soft");
  expect(
    renderToStaticMarkup(<StatusChip word="Partial" variant="warning" tone="quiet" />),
  ).toContain("bg-warning-soft");
  expect(renderToStaticMarkup(<StatusChip word="Updating" variant="info" />)).toContain(
    ">Updating</span>",
  );
});
