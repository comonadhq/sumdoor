import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { Read } from "../read";
import { formatAmount } from "./amount";
import { ReadValue } from "./read";

const labels = {
  loading: "Loading",
  updating: "Updating",
  partial: "Partial",
  notAvailable: "Not available",
  error: "Could not load",
  retry: "Try again",
};

test("[control:ui-states] every state keeps absence distinct from a literal 0", () => {
  const states: Read<number>[] = [
    { state: "ready", value: 0 },
    { state: "loading" },
    { state: "updating", value: 71 },
    { state: "partial", value: 52, reason: "2 of 5 Accounts synced" },
    { state: "not_available", reason: "No valuation" },
    { state: "empty" },
    { state: "error", requestId: "request-synthetic" },
  ];
  const output = states.map((read) =>
    renderToStaticMarkup(
      <ReadValue
        read={read}
        labels={labels}
        renderValue={(value) => (
          <strong>
            {
              formatAmount({
                amountMinor: value,
                currency: { code: "GBP", exponent: 2 },
                locale: "en-GB",
              }).text
            }
          </strong>
        )}
        empty={<p>No rows. Add data.</p>}
        onRetry={() => {}}
      />,
    ),
  );
  expect(output[0]).toContain("<strong>£0.00</strong>");
  expect(output[1]).toMatch(/aria-label="Loading"/);
  expect(output[2]).toContain("<strong>+£0.71</strong>");
  expect(output[2]).toContain("Updating");
  expect(output[2]).not.toContain("opacity");
  expect(output[3]).toContain("2 of 5 Accounts synced");
  expect(output[4]).toContain('aria-haspopup="dialog"');
  expect(output[4]).not.toContain("<strong>");
  expect(output[4]).not.toMatch(/>0</);
  expect(output[5]).toContain("No rows. Add data.");
  expect(output[6]).toContain('aria-haspopup="dialog"');
  expect(output[6]).toContain("Try again");
});

test("[control:ui-detail-projection] missing and error details expose named dialog buttons without changing caller inputs", () => {
  for (const read of [
    { state: "not_available", reason: "A balance has not been supplied." },
    { state: "error", requestId: "synthetic-request-213" },
  ] as const) {
    const markup = renderToStaticMarkup(
      <ReadValue
        read={read}
        labels={labels}
        renderValue={() => null}
        empty={null}
        onRetry={() => {}}
      />,
    );
    expect(markup).toContain('aria-haspopup="dialog"');
    expect(markup).toContain('aria-expanded="false"');
    expect(markup).toContain('type="button"');
    expect(markup).toContain(read.state === "error" ? "Could not load" : "Not available");
  }
});
