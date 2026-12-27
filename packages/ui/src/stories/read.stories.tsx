import type { Meta, StoryObj } from "@storybook/react-vite";
import { SOURCE_LOCALE } from "@sumdoor/i18n/locales";
import owner from "@sumdoor/supabase/seed/owner-market.json" with { type: "json" };

import { Amount } from "../components/amount";
import { Button } from "../components/button";
import { EmptyState } from "../components/empty-state";
import { ReadValue } from "../components/read";
import type { Read, Reason } from "../read";

const signedLabel = ({ amount, sign }: { amount: string; sign: "minus" | "plus" | "unsigned" }) =>
  sign === "minus" ? `minus ${amount}` : sign === "plus" ? `plus ${amount}` : amount;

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

const LABELS = {
  loading: "Loading value",
  updating: "Updating",
  partial: "Partial",
  notAvailable: "Not available",
  notEnabled: "Not enabled",
  error: "Error",
  retry: "Retry",
  reason: (reason: Reason) => REASON_LABELS[reason],
};

const STATES: readonly { readonly title: string; readonly read: Read<number> }[] = [
  { title: "Loading", read: { state: "loading" } },
  { title: "Updating", read: { state: "updating", value: 145000 } },
  {
    title: "Partial",
    read: {
      state: "partial",
      value: 98000,
      reason: "needs_reauth",
      detail: "2 of 5 accounts synced",
    },
  },
  {
    title: "Not available",
    read: {
      state: "not_available",
      reason: "missing_rate",
      detail: "No FX rate for 2026-10-01",
    },
  },
  { title: "Empty", read: { state: "empty" } },
  { title: "Error", read: { state: "error", requestId: "req_01JSUMDOOR99" } },
  { title: "Ready", read: { state: "ready", value: 245000 } },
];

const meta: Meta = {
  title: "Primitives/ReadValue",
};

export default meta;
type Story = StoryObj;

export const AllStates: Story = {
  render: () => (
    <div className="grid gap-4 sm:grid-cols-2">
      {STATES.map(({ title, read }) => (
        <div key={title} className="rounded-md border border-border bg-card p-4">
          <div className="mb-2 text-xs font-medium text-muted-foreground">{title}</div>
          <ReadValue
            read={read}
            labels={LABELS}
            onRetry={() => {}}
            empty={
              <EmptyState
                variant="none_yet"
                title="No rows yet"
                action={
                  <Button type="button" variant="outline" size="sm">
                    Import CSV
                  </Button>
                }
              />
            }
            renderValue={(value) => (
              <Amount
                amountMinor={value}
                currency={owner.currency}
                locale={SOURCE_LOCALE}
                signedLabel={signedLabel}
              />
            )}
          />
        </div>
      ))}
    </div>
  ),
};
