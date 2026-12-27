import { parseAsBoolean, parseAsString } from "nuqs";

export const categorySearchParser = parseAsString.withDefault("");
export const categoryCreateParser = parseAsBoolean.withDefault(false);
