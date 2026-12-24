import { decimalToMinor, MoneyError } from "@sumdoor/ledger/money";

const SPACES = /\s/g;
const MINUS_SIGNS = /^[\u2212\u2013]/;
const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function separatorsOf(locale: string) {
  const parts = new Intl.NumberFormat(locale, { useGrouping: true }).formatToParts(1234567.8);
  const valueOf = (type: "group" | "decimal") => parts.find((part) => part.type === type)?.value;
  return { group: valueOf("group")?.replace(SPACES, ""), decimal: valueOf("decimal") ?? "." };
}

export function minorFromInput(text: string, locale: string, exponent: number): number | null {
  const { group, decimal } = separatorsOf(locale);
  const compact = text.replace(SPACES, "").replace(MINUS_SIGNS, "-");
  const grouped =
    group === undefined || group === ""
      ? ""
      : `|\\d{1,3}(?:${escaped(group)}\\d{2,3})*${escaped(group)}\\d{3}`;
  const shape = new RegExp(`^-?(?:\\d+${grouped})(?:${escaped(decimal)}\\d+)?$`);
  if (!shape.test(compact)) return null;
  const [whole = "", fraction] = compact.split(decimal);
  const digits = group === undefined || group === "" ? whole : whole.replaceAll(group, "");
  try {
    return decimalToMinor(fraction === undefined ? digits : `${digits}.${fraction}`, exponent);
  } catch (error) {
    if (error instanceof MoneyError) return null;
    throw error;
  }
}
