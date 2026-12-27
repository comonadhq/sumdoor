import { SOURCE_LOCALE } from "./locales";

// Source: CLDR language plural rules (ADR 0023 D3 and D8); pinned here, never read from host Intl.
export type PluralCategory = "zero" | "one" | "two" | "few" | "many" | "other";

export interface CldrPluralSpec {
  readonly cardinal: readonly PluralCategory[];
  readonly ordinal: readonly PluralCategory[];
}

export const CLDR_PLURAL_CATEGORIES: Readonly<Record<string, CldrPluralSpec>> = {
  [SOURCE_LOCALE]: {
    cardinal: ["one", "other"],
    ordinal: ["one", "two", "few", "other"],
  },
};
