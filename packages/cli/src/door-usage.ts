export type DoorFlag = Readonly<{
  readonly field: string;
  readonly flag: string;
  readonly description: string;
  readonly takes: "text" | "boolean" | "text_or_null";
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
  ["wallets.list", { description: "List every Wallet of the Space", flags: [] }],
  [
    "wallets.upsert",
    {
      description: "Create a Wallet, or rename the one whose id is given",
      flags: [text("id", "id", "Wallet id to rename"), text("name", "name", "Wallet name")],
    },
  ],
]);
