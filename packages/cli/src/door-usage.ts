export type DoorFlag = Readonly<{
  readonly field: string;
  readonly flag: string;
  readonly description: string;
  readonly takes: "text" | "boolean" | "text_or_null" | "integer";
  readonly within?: string;
}>;

export type DoorUsage = Readonly<{
  readonly description: string;
  readonly flags: readonly DoorFlag[];
}>;

const text = (field: string, flag: string, description: string): DoorFlag => ({
  field,
  flag,
  description,
  takes: "text",
});

const ACCOUNT_ID = text("id", "id", "Account id");
const KIND = text("kind", "kind", "Account kind, for example checking, savings or cash");
const CLASSIFICATION = text("classification", "classification", "asset or liability");

export const GROUP_DESCRIPTIONS: ReadonlyMap<string, string> = new Map([
  ["accounts", "Read, create and update your Accounts"],
  ["wallets", "List, create and rename your Wallets"],
  ["reports", "Read reports about your Space"],
]);

export const DOOR_USAGE: ReadonlyMap<string, DoorUsage> = new Map([
  ["accounts.list", { description: "List every Account of the Space", flags: [] }],
  ["accounts.get", { description: "Read one Account", flags: [ACCOUNT_ID] }],
  [
    "accounts.createManual",
    {
      description: "Create an Account that no Connection feeds",
      flags: [
        text("name", "name", "Account name"),
        KIND,
        text("currency", "currency", "ISO 4217 currency code; it never changes afterwards"),
        CLASSIFICATION,
        text("walletId", "wallet-id", "Wallet that groups the Account"),
        text("openedAt", "opened-at", "Opening date, YYYY-MM-DD"),
        {
          field: "manual",
          flag: "manual",
          description: "Whether you keep the Account by hand",
          takes: "boolean",
        },
      ],
    },
  ],
  [
    "accounts.update",
    {
      description: "Change the fields given and leave the others as they are",
      flags: [
        ACCOUNT_ID,
        text("name", "name", "Account name"),
        {
          field: "walletId",
          flag: "wallet-id",
          description: "Wallet that groups the Account",
          takes: "text_or_null",
        },
        KIND,
        CLASSIFICATION,
        {
          field: "enabled",
          flag: "enabled",
          description: "Whether the Account is in use",
          takes: "boolean",
        },
      ],
    },
  ],
  [
    "accounts.kinds",
    { description: "List the kinds an Account can be, with their names", flags: [] },
  ],
  [
    "accounts.balances",
    {
      description: "Read the balance of each enabled Account at the end of a day",
      flags: [text("date", "date", "Day to read, YYYY-MM-DD; today when left out")],
    },
  ],
  [
    "accounts.history",
    {
      description: "Read the Daily balances of one Account over a range of days",
      flags: [
        ACCOUNT_ID,
        text("from", "from", "First day, YYYY-MM-DD; one year before the last when left out"),
        text("to", "to", "Last day, YYYY-MM-DD; today when left out"),
      ],
    },
  ],
  [
    "accounts.valuations",
    { description: "List the Valuations of one Account, latest first", flags: [ACCOUNT_ID] },
  ],
  [
    "accounts.setValuation",
    {
      description: "State the balance of one Account at the end of a day",
      flags: [
        ACCOUNT_ID,
        text("date", "date", "Day of the Valuation, YYYY-MM-DD"),
        {
          field: "amountMinor",
          flag: "amount-minor",
          description: "Balance in minor units of the Account currency; an amount owed is positive",
          takes: "integer",
          within: "value",
        },
        {
          field: "currency",
          flag: "currency",
          description: "Currency of the Account",
          takes: "text",
          within: "value",
        },
        text("kind", "kind", "current_anchor, opening_anchor or reconciliation"),
        text("note", "note", "Note to keep with the Valuation"),
      ],
    },
  ],
  ["wallets.list", { description: "List every Wallet of the Space", flags: [] }],
  [
    "wallets.upsert",
    {
      description: "Create a Wallet, or rename the one whose id is given",
      flags: [text("id", "id", "Wallet id to rename"), text("name", "name", "Wallet name")],
    },
  ],
  [
    "reports.netWorth",
    {
      description: "Read the net worth of the Space in its Base currency",
      flags: [text("range", "range", "Range of the report; 1Y when left out")],
    },
  ],
]);
