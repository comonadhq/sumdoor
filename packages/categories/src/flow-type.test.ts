import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import {
  CATEGORY_FLOW_TYPE_DEFAULTS,
  FLOW_TYPES,
  type FlowType,
  type Importance,
  IMPORTANCES,
  type TransactionKind,
} from "@sumdoor/db/vocabularies";

import {
  deriveFlowType,
  type FlowTypeInput,
  isRefund,
  REFUND_WINDOW_DAYS,
  type RefundInput,
} from "./index";

const OUTFLOW: FlowTypeInput = {
  flowTypeOverride: null,
  kind: "standard",
  providerCategory: null,
  providerMode: null,
  series: null,
  categoryFlowTypeDefault: null,
  amountMinor: -1250,
};
const INFLOW: FlowTypeInput = { ...OUTFLOW, amountMinor: 1250 };

const confirmed = (importance: Importance, flowTypeOverride: FlowType | null = null) => ({
  userConfirmed: true,
  importance,
  flowTypeOverride,
});

type Fixture = readonly [name: string, input: FlowTypeInput, expected: FlowType];

const TRANSFER_KINDS = [
  "transfer",
  "cc_payment",
  "cash_advance",
  "balance_transfer",
  "loan_payment",
  "cash_withdrawal",
] as const satisfies readonly TransactionKind[];

function providerCodes(file: string): readonly string[] {
  return readFileSync(join(import.meta.dir, "../fixtures", file), "utf8")
    .split("\n")
    .filter((line) => line !== "" && !line.startsWith("#"));
}

describe("I6_flow_type_precedence", () => {
  describe("[control:B10-S3-PRECEDENCE] each row of ADR 0013 D4", () => {
    test.each<Fixture>([
      [
        "row 1: the override of the User wins over every other signal",
        {
          flowTypeOverride: "savings_investment",
          kind: "transfer",
          providerCategory: "BANK_FEES_ATM_FEES",
          providerMode: "fee",
          series: confirmed("essential", "income"),
          categoryFlowTypeDefault: "discretionary_irregular",
          amountMinor: -1250,
        },
        "savings_investment",
      ],
      [
        "row 1: the override wins over a refund",
        { ...INFLOW, flowTypeOverride: "income", kind: "refund" },
        "income",
      ],
      [
        "row 2: a Transfer kind wins over the fee signal, the series and the Category",
        {
          ...OUTFLOW,
          kind: "cc_payment",
          providerCategory: "BANK_FEES_ATM_FEES",
          providerMode: "fee",
          series: confirmed("essential"),
          categoryFlowTypeDefault: "essential_regular",
        },
        "transfer",
      ],
      [
        "row 1: the override wins over loan interest",
        { ...OUTFLOW, flowTypeOverride: "loan_principal", kind: "loan_interest" },
        "loan_principal",
      ],
      ["row 3: loan interest", { ...OUTFLOW, kind: "loan_interest" }, "fees_interest"],
      ["row 3: loan interest on an inflow", { ...INFLOW, kind: "loan_interest" }, "fees_interest"],
      [
        "row 3: a bank fee code on an inflow",
        { ...INFLOW, providerCategory: "BANK_FEES_ATM_FEES" },
        "fees_interest",
      ],
      [
        "row 3: the fee signal wins over a refund",
        { ...INFLOW, kind: "refund", providerCategory: "BANK_FEES_LATE_FEES" },
        "fees_interest",
      ],
      [
        "row 3: the fee signal wins over the series and the Category",
        {
          ...OUTFLOW,
          providerMode: "fee",
          series: confirmed("essential", "income"),
          categoryFlowTypeDefault: "essential_regular",
        },
        "fees_interest",
      ],
      [
        "row 4: a refund wins over the series, the Category and the sign",
        {
          ...INFLOW,
          kind: "refund",
          series: confirmed("income"),
          categoryFlowTypeDefault: "essential_regular",
        },
        "refund",
      ],
      [
        "row 5: a confirmed series wins over the Category",
        {
          ...OUTFLOW,
          series: confirmed("essential"),
          categoryFlowTypeDefault: "discretionary_irregular",
        },
        "essential_regular",
      ],
      [
        "row 6: an outflow takes the default of its Category",
        { ...OUTFLOW, categoryFlowTypeDefault: "loan_principal" },
        "loan_principal",
      ],
      ["row 7: an inflow", INFLOW, "income"],
      ["row 8: an outflow with no signal", OUTFLOW, "uncategorised"],
      [
        "row 8: a zero amount is no outflow and no inflow",
        { ...OUTFLOW, categoryFlowTypeDefault: "essential_regular", amountMinor: 0 },
        "uncategorised",
      ],
    ])("%s", (_name, input, expected) => {
      expect(deriveFlowType(input)).toBe(expected);
    });

    test.each(TRANSFER_KINDS)("row 2: %s is hidden in both directions", (kind) => {
      expect([deriveFlowType({ ...OUTFLOW, kind }), deriveFlowType({ ...INFLOW, kind })]).toEqual([
        "transfer",
        "transfer",
      ]);
    });
  });

  describe("[control:B10-S3-SERIES] row 5, the Recurring series", () => {
    test.each<readonly [Importance, FlowType, FlowType]>([
      ["essential", "essential_regular", "essential_regular"],
      ["subscription", "essential_regular", "essential_regular"],
      ["income", "income", "income"],
      ["transfer", "discretionary_irregular", "income"],
      ["other", "discretionary_irregular", "income"],
    ])(
      "a confirmed %s series gives %s on an outflow and %s on an inflow",
      (importance, out, into) => {
        const signals = {
          series: confirmed(importance),
          categoryFlowTypeDefault: "discretionary_irregular",
        } as const;
        expect(deriveFlowType({ ...OUTFLOW, ...signals })).toBe(out);
        expect(deriveFlowType({ ...INFLOW, ...signals })).toBe(into);
      },
    );

    test.each<Importance>(["essential", "transfer", "other"])(
      "the override of a confirmed %s series wins over its importance",
      (importance) => {
        const series = confirmed(importance, "savings_investment");
        expect(deriveFlowType({ ...OUTFLOW, series })).toBe("savings_investment");
      },
    );

    test("a series that the User did not confirm changes nothing", () => {
      const series = { ...confirmed("essential", "income"), userConfirmed: false };
      expect(deriveFlowType({ ...OUTFLOW, series })).toBe("uncategorised");
      expect(
        deriveFlowType({ ...OUTFLOW, series, categoryFlowTypeDefault: "discretionary_irregular" }),
      ).toBe("discretionary_irregular");
      expect(deriveFlowType({ ...INFLOW, series })).toBe("income");
    });
  });

  describe("[control:B10-S3-SIGN] the sign and the Category", () => {
    test("interest earned is income and interest paid is a fee", () => {
      const interest = { categoryFlowTypeDefault: "fees_interest" } as const;
      expect(deriveFlowType({ ...INFLOW, ...interest })).toBe("income");
      expect(deriveFlowType({ ...OUTFLOW, ...interest })).toBe("fees_interest");
    });

    test.each(CATEGORY_FLOW_TYPE_DEFAULTS)(
      "the default %s is a Flow type that only an outflow takes",
      (categoryFlowTypeDefault) => {
        expect(FLOW_TYPES).toContain(categoryFlowTypeDefault);
        expect(deriveFlowType({ ...OUTFLOW, categoryFlowTypeDefault })).toBe(
          categoryFlowTypeDefault,
        );
        expect(deriveFlowType({ ...INFLOW, categoryFlowTypeDefault })).toBe("income");
      },
    );

    test("the smallest amounts keep their sign", () => {
      const categoryFlowTypeDefault = "essential_regular";
      expect(deriveFlowType({ ...OUTFLOW, categoryFlowTypeDefault, amountMinor: -1 })).toBe(
        "essential_regular",
      );
      expect(deriveFlowType({ ...OUTFLOW, categoryFlowTypeDefault, amountMinor: 1 })).toBe(
        "income",
      );
    });

    test("a move to another Category follows the new default, unless an override is set", () => {
      const before = { ...OUTFLOW, categoryFlowTypeDefault: "discretionary_irregular" } as const;
      const after = { ...before, categoryFlowTypeDefault: "essential_regular" } as const;
      expect([deriveFlowType(before), deriveFlowType(after)]).toEqual([
        "discretionary_irregular",
        "essential_regular",
      ]);
      expect(deriveFlowType({ ...after, flowTypeOverride: "fees_interest" })).toBe("fees_interest");
    });
  });

  describe("[control:B10-S3-FEE-SIGNAL] the institution-fee signal of row 3", () => {
    test("only the bank fee codes of the two Provider lists give the signal", () => {
      const codes = [
        ...providerCodes("plaid-pfc-v2-detailed.txt"),
        ...providerCodes("saltedge-v6-personal.txt"),
      ];
      const fees = codes.filter(
        (providerCategory) => deriveFlowType({ ...OUTFLOW, providerCategory }) === "fees_interest",
      );
      expect(fees).toEqual([
        "BANK_FEES_ATM_FEES",
        "BANK_FEES_CASH_ADVANCE",
        "BANK_FEES_FOREIGN_TRANSACTION_FEES",
        "BANK_FEES_INSUFFICIENT_FUNDS",
        "BANK_FEES_INTEREST_CHARGE",
        "BANK_FEES_LATE_FEES",
        "BANK_FEES_OTHER_BANK_FEES",
        "BANK_FEES_OVERDRAFT_FEES",
        "fees_and_charges.provider_fee",
      ]);
    });

    test.each(["GOVERNMENT_AND_NON_PROFIT_TAX_PAYMENT", "fees_and_charges.taxes"])(
      "the tax code %s is never a fee, also in the fee mode",
      (providerCategory) => {
        const tax = { ...OUTFLOW, providerCategory, providerMode: "fee" } as const;
        expect(deriveFlowType(tax)).toBe("uncategorised");
        expect(deriveFlowType({ ...tax, categoryFlowTypeDefault: "essential_regular" })).toBe(
          "essential_regular",
        );
      },
    );

    test("a laundry purchase follows its Category, and a loan repayment can move to loan principal", () => {
      expect(
        deriveFlowType({
          ...OUTFLOW,
          providerCategory: "fees_and_charges.service_fee",
          categoryFlowTypeDefault: "discretionary_irregular",
        }),
      ).toBe("discretionary_irregular");
      const loan = { ...OUTFLOW, providerCategory: "fees_and_charges.loans" };
      expect(deriveFlowType({ ...loan, categoryFlowTypeDefault: "fees_interest" })).toBe(
        "fees_interest",
      );
      expect(deriveFlowType({ ...loan, categoryFlowTypeDefault: "loan_principal" })).toBe(
        "loan_principal",
      );
    });

    test("the fee mode gives the signal to a row with the code uncategorized", () => {
      const uncategorized = { ...OUTFLOW, providerCategory: "uncategorized" };
      expect(deriveFlowType({ ...uncategorized, providerMode: "fee" })).toBe("fees_interest");
      expect(deriveFlowType(uncategorized)).toBe("uncategorised");
    });

    test("only the fee mode gives the signal without a code", () => {
      expect(deriveFlowType({ ...OUTFLOW, providerMode: "fee" })).toBe("fees_interest");
      expect(deriveFlowType({ ...OUTFLOW, providerMode: "normal" })).toBe("uncategorised");
      expect(deriveFlowType({ ...OUTFLOW, providerMode: "transfer" })).toBe("uncategorised");
    });
  });

  describe("[control:B10-S3-REFUND] the refund hook of ADR 0013 D5", () => {
    const CARD: RefundInput = {
      kind: "standard",
      amountMinor: 1250,
      accountClassification: "liability",
      daysSinceMerchantOutflow: null,
    };
    const CURRENT: RefundInput = { ...CARD, accountClassification: "asset" };

    test.each<readonly [string, RefundInput, boolean]>([
      ["a positive amount on a liability Account", CARD, true],
      ["the same amount as a card payment leg", { ...CARD, kind: "cc_payment" }, false],
      ["a negative amount on a liability Account", { ...CARD, amountMinor: -1250 }, false],
      ["a zero amount on a liability Account", { ...CARD, amountMinor: 0 }, false],
      ["a positive amount with no earlier outflow", CURRENT, false],
      ["an outflow on the same day", { ...CURRENT, daysSinceMerchantOutflow: 0 }, true],
      ["an outflow 180 days before", { ...CURRENT, daysSinceMerchantOutflow: 180 }, true],
      ["an outflow 181 days before", { ...CURRENT, daysSinceMerchantOutflow: 181 }, false],
      ["an outflow on a later day", { ...CURRENT, daysSinceMerchantOutflow: -1 }, false],
      [
        "a negative amount with an earlier outflow",
        { ...CURRENT, amountMinor: -1250, daysSinceMerchantOutflow: 30 },
        false,
      ],
      ["a row that is a refund already", { ...CARD, kind: "refund" }, true],
      [
        "a refund on an asset Account with an outflow 30 days before",
        { ...CURRENT, kind: "refund", daysSinceMerchantOutflow: 30 },
        true,
      ],
      [
        "a refund on an asset Account with an outflow 181 days before",
        { ...CURRENT, kind: "refund", daysSinceMerchantOutflow: 181 },
        false,
      ],
    ])("%s", (_name, input, expected) => {
      expect(isRefund(input)).toBe(expected);
    });

    test.each([...TRANSFER_KINDS, "loan_interest"] as const)("%s keeps its kind", (kind) => {
      expect(isRefund({ ...CARD, kind, daysSinceMerchantOutflow: 1 })).toBe(false);
    });

    test("the window is 180 days, and a refund is never income", () => {
      expect(REFUND_WINDOW_DAYS).toBe(180);
      expect(deriveFlowType({ ...INFLOW, kind: isRefund(CARD) ? "refund" : "standard" })).toBe(
        "refund",
      );
    });
  });
});

test("[control:B20-IMPORTANCE] the five classifications supply no signal before confirmation", () => {
  expect(IMPORTANCES).toEqual(["essential", "subscription", "income", "transfer", "other"]);
  for (const importance of IMPORTANCES) {
    const series = { ...confirmed(importance, "income"), userConfirmed: false };
    expect(deriveFlowType({ ...OUTFLOW, series })).toBe("uncategorised");
    expect(deriveFlowType({ ...OUTFLOW, kind: "cc_payment", series: confirmed(importance) })).toBe(
      "transfer",
    );
  }
});
