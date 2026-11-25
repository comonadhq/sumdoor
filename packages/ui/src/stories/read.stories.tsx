import type { Meta, StoryObj } from "@storybook/react-vite";
import { Amount } from "../components/amount";
import { Button } from "../components/button";
import { EmptyState } from "../components/empty-state";
import { ReadValue } from "../components/read";
import type { Read } from "../read";

const signedLabel = ({ amount, sign }: { amount: string; sign: "minus" | "plus" | "unsigned" }) =>
  sign === "minus" ? `minus ${amount}` : sign === "plus" ? `plus ${amount}` : amount;

const LABELS = {
  loading: "Loading value",
  updating: "Updating",
  partial: "Partial",
  notAvailable: "Not available",
  error: "Error",
  retry: "Retry",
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
  { title: "Error", read: { state: "error", requestId: "req_01JNECH99" } },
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
                currency={{ code: "GBP", exponent: 2 }}
                locale="en-GB"
                signedLabel={signedLabel}
              />
            )}
          />
        </div>
      ))}
    </div>
  ),
};
