import { parseAsBoolean, parseAsString, parseAsStringLiteral } from "nuqs/server";

export const ACCOUNT_SHEET = "account";
export const ACCOUNT_CREATE_SHEET = "account-create";

export const createdAccountParser = parseAsString;
export const NET_WORTH_RANGES = ["1M", "3M", "1Y", "All"] as const;
export const NET_WORTH_PARAMS = {
  range: parseAsStringLiteral(NET_WORTH_RANGES).withDefault("1Y"),
  mask: parseAsBoolean.withDefault(false),
};
