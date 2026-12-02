import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { NOT_ENABLED_REASONS, READ_REASONS } from "@sumdoor/permissions/read";
import { renderToStaticMarkup } from "react-dom/server";

import {
  NOT_ENABLED_REASONS as UI_NOT_ENABLED_REASONS,
  type Read,
  READ_REASONS as UI_READ_REASONS,
  type Reason,
} from "../read";
import { formatAmount } from "./amount";
import { ReadValue } from "./read";

const REASON_LABELS: Readonly<Record<Reason, string>> = {
  history_shallow: "Account history is incomplete",
  consent_expired: "Bank consent expired",
  needs_reauth: "Account needs reconnecting",
  sync_failed: "Last bank sync failed",
  test_status_expired: "Bank test access ended",
  provider_unsupported: "Not supported by this provider",
  no_original_amount: "Original currency amount not reported",
  missing_rate: "FX rate is not available for this date",
  not_calibrated: "Not enough history to calibrate yet",
  not_yet_detected: "Not detected yet",
  needs_terms: "Account terms are needed",
  feature_flag_off: "This feature is turned off",
  plan_gated: "Not included in the current plan",
  market_not_open: "Not available in this market yet",
  deletion_pending: "Space deletion is pending",
  onboarding_incomplete: "Finish onboarding first",
  assistant_allowance: "Assistant allowance reached",
  no_balance: "No balance recorded yet",
  needs_review: "Transaction needs review",
};

const labels = {
  loading: "Loading",
  updating: "Updating",
  partial: "Partial",
  notAvailable: "Not available",
  notEnabled: "Not enabled",
  error: "Could not load",
  retry: "Try again",
  reason: (reason: Reason) => REASON_LABELS[reason],
};

test("[control:ui-states] every state keeps absence distinct from a literal 0", () => {
  const states: Read<number>[] = [
    { state: "ready", value: 0 },
    { state: "loading" },
    { state: "updating", value: 71 },
    { state: "partial", value: 52, reason: "needs_reauth", detail: "2 of 5 Accounts synced" },
    { state: "not_available", reason: "no_balance", detail: "No valuation" },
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
    {
      state: "not_available",
      reason: "no_balance",
      detail: "A balance has not been supplied.",
    },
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

test("[control:T28-UI-MEMBERS] UI Read takes server reasons from permissions and renders not_enabled distinct from literal 0", () => {
  expect(UI_READ_REASONS).toBe(READ_REASONS);
  expect(UI_NOT_ENABLED_REASONS).toBe(NOT_ENABLED_REASONS);

  const disabled: Read<number> = {
    state: "not_enabled",
    reason: "provider_unsupported",
    detail: "Bank connections are not enabled for this market",
  };
  const markup = renderToStaticMarkup(
    <ReadValue<number>
      read={disabled}
      labels={labels}
      renderValue={(value) => <strong>{value}</strong>}
      empty={null}
      onRetry={() => {}}
    />,
  );
  expect(markup).toContain('aria-haspopup="dialog"');
  expect(markup).toContain("Not enabled");
  expect(markup).not.toContain("<strong>");
  expect(markup).not.toMatch(/>0</);

  const resolvedReasons: Reason[] = [];
  const trackingLabels = {
    ...labels,
    reason: (reason: Reason) => {
      resolvedReasons.push(reason);
      return REASON_LABELS[reason];
    },
  };

  const withoutDetail: readonly Read<number>[] = [
    { state: "partial", value: 52, reason: "needs_reauth" },
    { state: "not_available", reason: "no_balance" },
    { state: "not_enabled", reason: "provider_unsupported" },
  ];
  const outputs = withoutDetail.map((read) =>
    renderToStaticMarkup(
      <ReadValue<number>
        read={read}
        labels={trackingLabels}
        renderValue={(value) => <strong>{value}</strong>}
        empty={null}
        onRetry={() => {}}
      />,
    ),
  );
  expect(resolvedReasons).toEqual(["needs_reauth", "no_balance", "provider_unsupported"]);
  expect(outputs[0]).toContain("Account needs reconnecting");
  expect(outputs[0]).not.toContain("needs_reauth");
  expect(outputs[1]).not.toContain("no_balance");
  expect(outputs[2]).not.toContain("provider_unsupported");
});

test("read.tsx does not call buttonVariants from a use-client module", () => {
  const readSource = readFileSync(join(import.meta.dir, "read.tsx"), "utf8");
  const isClientRead = /^\s*["']use client["']/.test(readSource);
  if (!isClientRead) {
    expect(readSource).not.toMatch(
      /import\s+\{[^}]*\bbuttonVariants\b[^}]*\}\s+from\s+["']\.\/button["']/,
    );
    const variantsSource = readFileSync(
      join(import.meta.dir, "..", "lib", "button-variants.ts"),
      "utf8",
    );
    expect(variantsSource).not.toMatch(/^\s*["']use client["']/);
  }
});
