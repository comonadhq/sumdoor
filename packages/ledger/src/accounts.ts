export type AccountClassification = "asset" | "liability";

const LIABILITY_KINDS: ReadonlySet<string> = new Set(["credit_card", "loan", "mortgage"]);

export function defaultClassification(kind: string): AccountClassification {
  return LIABILITY_KINDS.has(kind) ? "liability" : "asset";
}

const ACCOUNT_FIELDS = ["name", "walletId", "kind", "classification", "enabled"] as const;

export type AccountField = (typeof ACCOUNT_FIELDS)[number];

const CONNECTION_FED_FIELDS = ["walletId", "enabled"] as const satisfies readonly AccountField[];

export type AccountState = {
  readonly connectionFed: boolean;
  readonly manual: boolean;
  readonly hasRows: boolean;
};

export type AccountChange = {
  readonly fields: readonly AccountField[];
  readonly becomesCash: boolean;
};

export type AccountChangeRefusal = "connection_fed" | "account_not_manual" | "account_has_rows";

export type AccountChangeVerdict = {
  readonly changeable: readonly AccountField[];
  readonly refusal: AccountChangeRefusal | null;
};

function changeableFields({ connectionFed, hasRows }: AccountState): readonly AccountField[] {
  if (connectionFed) return CONNECTION_FED_FIELDS;
  return ACCOUNT_FIELDS.filter((field) => field !== "classification" || !hasRows);
}

/** Judges a change of an Account: the fields its state admits, and the first refusal that stands. */
export function judgeAccountChange(
  state: AccountState,
  change: AccountChange,
): AccountChangeVerdict {
  const changeable = changeableFields(state);
  const touchesFixedField = change.fields.some((field) => !changeable.includes(field));
  if (state.connectionFed && touchesFixedField) return { changeable, refusal: "connection_fed" };
  if (change.becomesCash && !state.manual) return { changeable, refusal: "account_not_manual" };
  return { changeable, refusal: touchesFixedField ? "account_has_rows" : null };
}
