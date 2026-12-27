import type { Meta, StoryObj } from "@storybook/react-vite";
import { SOURCE_LOCALE } from "@sumdoor/i18n/locales";
import owner from "@sumdoor/supabase/seed/owner-market.json" with { type: "json" };

import { Amount } from "../components/amount";

const signedLabel = ({ amount, sign }: { amount: string; sign: "minus" | "plus" | "unsigned" }) =>
  sign === "minus" ? `minus ${amount}` : sign === "plus" ? `plus ${amount}` : amount;

const meta: Meta<typeof Amount> = {
  title: "Primitives/Amount",
  component: Amount,
};

export default meta;
type Story = StoryObj<typeof Amount>;

export const Currencies: Story = {
  render: () => (
    <div className="flex flex-col items-end gap-2">
      <Amount
        amountMinor={125045}
        currency={owner.currency}
        locale={SOURCE_LOCALE}
        signedLabel={signedLabel}
      />
      <Amount
        amountMinor={-4250}
        currency={{ code: "USD", exponent: 2 }}
        locale={SOURCE_LOCALE}
        signedLabel={signedLabel}
      />
      <Amount
        amountMinor={89200}
        currency={{ code: "EUR", exponent: 2 }}
        locale={SOURCE_LOCALE}
        signedLabel={signedLabel}
      />
      <Amount
        amountMinor={-14800}
        currency={{ code: "JPY", exponent: 0 }}
        locale={SOURCE_LOCALE}
        signedLabel={signedLabel}
      />
      <Amount
        amountMinor={12345}
        currency={{ code: "KWD", exponent: 3 }}
        locale={SOURCE_LOCALE}
        signedLabel={signedLabel}
      />
      <Amount
        amountMinor={125045}
        currency={owner.currency}
        locale={SOURCE_LOCALE}
        mask
        maskedLabel="Hidden amount"
        signedLabel={signedLabel}
      />
    </div>
  ),
};
