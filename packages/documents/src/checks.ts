import { roundHalfEven } from "@sumdoor/ledger/money";

import { amountMinor } from "./extract";
import {
  type Answer,
  type Exponents,
  type Field,
  type Fields,
  fieldsOf,
  missingFields,
} from "./quality";

function sumOfLines(lines: Fields["lineItems"]) {
  if (!lines?.length) return null;
  let sum = 0n;
  for (const { amountMinor } of lines) {
    if (amountMinor === null) return null;
    sum += BigInt(amountMinor);
  }
  return sum;
}

function exactRate(tax: bigint, subtotal: bigint) {
  let rest = tax % subtotal;
  let result = (tax / subtotal).toString();
  if (rest === 0n) return result;
  result += ".";
  const maxFractionDigits = 53;
  for (let i = 0; rest && i < maxFractionDigits; i++) {
    rest *= 10n;
    result += (rest / subtotal).toString();
    rest %= subtotal;
  }
  return rest === 0n ? result : null;
}

function printedTax(subtotal: bigint, rate: string) {
  const point = rate.indexOf(".");
  const wholeEnd = point < 0 ? rate.length : point;
  let start = 0;
  while (start + 1 < wholeEnd && rate[start] === "0") start++;
  let end = rate.length;
  if (point >= 0) {
    while (end > point + 1 && rate[end - 1] === "0") end--;
    if (end === point + 1) end = point;
  }
  const digits = rate.slice(start, end).replace(".", "");
  const scale = point < 0 || end === point ? 0 : end - point - 1;
  return roundHalfEven(subtotal * BigInt(digits), 10n ** BigInt(scale));
}

export function checkFields(answer: Answer, exponents: Exponents) {
  const fields = fieldsOf(answer, exponents);
  const repairs: Field[] = [];
  const flags: Field[] = [];
  const lines = sumOfLines(fields.lineItems);
  function repair(key: "subtotal" | "total" | "tax", value: bigint) {
    if (value < 0n) {
      flags.push("total");
      return;
    }
    const minor = amountMinor(value.toString(), 0);
    if (minor !== null && fields[key] === null) {
      fields[key] = minor;
      repairs.push(key);
    }
  }
  if (fields.subtotal === null) {
    const difference =
      fields.total !== null && fields.tax !== null
        ? BigInt(fields.total) - BigInt(fields.tax)
        : null;
    if (lines !== null && difference !== null && lines !== difference) flags.push("subtotal");
    else if (lines !== null) repair("subtotal", lines);
    else if (difference !== null) repair("subtotal", difference);
  }
  if (fields.subtotal !== null) {
    const subtotal = BigInt(fields.subtotal);
    if (fields.tax === null && fields.total !== null)
      repair("tax", BigInt(fields.total) - subtotal);
    if (fields.tax !== null) {
      const tax = BigInt(fields.tax);
      if (fields.total === null) repair("total", subtotal + tax);
      else if (subtotal + tax !== BigInt(fields.total)) flags.push("total");
      if (subtotal === 0n) {
        if (tax !== 0n || fields.taxRate !== null) flags.push("taxRate");
      } else if (fields.taxRate !== null) {
        if (printedTax(subtotal, fields.taxRate) !== tax) flags.push("taxRate");
      } else {
        const rate = exactRate(tax, subtotal);
        if (rate !== null) {
          fields.taxRate = rate;
          repairs.push("taxRate");
        }
      }
    }
    if (lines !== null && lines !== subtotal) flags.push("lineItems");
  }
  if (
    fields.type === "invoice" &&
    fields.dueDate &&
    fields.invoiceDate &&
    fields.dueDate < fields.invoiceDate
  )
    flags.push("dueDate");
  const missing = missingFields(fields);
  const values: Partial<Record<Field, unknown>> = answer;
  function reason(key: Field) {
    if (values[key] == null) return "missing";
    if (key === "lineItems" && !answer.lineItems?.length) return "invalid";
    return fields.currency === null && key !== "currency" ? "unknown_currency" : "invalid";
  }
  const reasons = Object.fromEntries(missing.map((key) => [key, reason(key)]));
  return { fields, missing, reasons, repairs, flags };
}
