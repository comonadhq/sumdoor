import { decimalToMinor, MoneyError } from "@sumdoor/ledger/money";

import type { DecimalSeparator, Signage } from "./mapping";

const integer = {
  point: /^\d{1,3}([, \u00a0\u202f'’])\d{3}(?:\1\d{3})*$/,
  comma: /^\d{1,3}([. \u00a0\u202f'’])\d{3}(?:\1\d{3})*$/,
};

function canonical(cell: string, mark: DecimalSeparator): string | undefined {
  const unsigned = cell.replace(/^[+−-]/, "");
  const [whole = "", fraction, extra] = unsigned.split(mark === "point" ? "." : ",");
  if (extra !== undefined || (fraction !== undefined && !/^\d+$/.test(fraction))) return undefined;
  if (!/^\d+$/.test(whole) && !integer[mark].test(whole)) return undefined;
  const sign = /^[-−]/.test(cell) ? "-" : "";
  return sign + whole.replace(/\D/g, "") + (fraction === undefined ? "" : "." + fraction);
}

export function inferDecimal(cells: readonly string[]): DecimalSeparator | undefined {
  const evidence = new Set<DecimalSeparator>();
  let ambiguous = false;
  for (const cell of cells) {
    const text = cell.trim();
    if (!/[.,]/.test(text)) continue;
    const point = canonical(text, "point");
    const comma = canonical(text, "comma");
    if (point && comma) ambiguous ||= /[1-9]/.test(text);
    else if (point) evidence.add("point");
    else if (comma) evidence.add("comma");
  }
  if (evidence.size === 2 || (!evidence.size && ambiguous)) return undefined;
  return evidence.has("comma") ? "comma" : "point";
}

export function figure(cell: string, mark: DecimalSeparator, exponent: number) {
  const text = cell.trim();
  if (!text) return "amount_missing";
  const decimal = canonical(text, mark);
  if (!decimal) return "amount_unreadable";
  try {
    return decimalToMinor(decimal, exponent);
  } catch (error) {
    if (!(error instanceof MoneyError)) throw error;
    switch (error.code) {
      case "invalid_decimal":
        return "amount_unreadable";
      case "excess_precision":
        return "amount_excess_precision";
      case "out_of_range":
        return "amount_out_of_range";
      default:
        throw error;
    }
  }
}

export interface Figures {
  out: string;
  incoming: string;
  fee: string;
}

export function amount(
  { out, incoming, fee }: Figures,
  mark: DecimalSeparator,
  exponent: number,
  signage: Signage,
) {
  const debit = figure(out, mark, exponent);
  const credit = figure(incoming, mark, exponent);
  const charge = figure(fee, mark, exponent);
  if (credit === "amount_missing" && debit === "amount_missing") return "amount_missing";
  for (const reason of [
    "amount_unreadable",
    "amount_excess_precision",
    "amount_out_of_range",
  ] as const) {
    if (debit === reason || credit === reason || charge === reason) return reason;
  }
  const signed = typeof debit === "number" ? (signage === "outflow_positive" ? -debit : debit) : 0;
  const received = typeof credit === "number" ? credit : 0;
  if (signed && received) return "amount_ambiguous";
  const net = signed + received - (typeof charge === "number" ? Math.abs(charge) : 0);
  return Number.isSafeInteger(net) ? net : "amount_out_of_range";
}
