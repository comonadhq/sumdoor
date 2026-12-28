import { expect, test } from "bun:test";

import { fakeProvider } from "@sumdoor/llm";

import { mappingGoldens } from "../goldens/mappings";
import { mappingAnswerSchema, mappingRequest, readCsv } from "./index";

const provider = fakeProvider(mappingGoldens);
const currencies = new Map([["EUR", 2]]);

test.each([
  [
    "custom columns",
    "When,Details,Shop,Change,Unit\n2026-02-03,Ticket,City Tram,-2.50,EUR",
    {
      date: "When",
      description: "Details",
      counterparty: "Shop",
      amount: "Change",
      currency: "Unit",
    },
  ],
  [
    "no counterparty for a cardholder",
    "Day,Cardholder,Memo,Value,ISO\n2026-01-10,Sample A,Book,-7.90,EUR",
    { date: "Day", description: "Memo", amount: "Value", currency: "ISO" },
  ],
  [
    "booking date after authorisation",
    "Authorised,Booked,Detail,Sum,Unit\n2026-01-10,2026-01-12,Ticket,-2.50,EUR",
    { date: "Booked", description: "Detail", amount: "Sum", currency: "Unit" },
  ],
  [
    "separate outflows and inflows",
    "Booked,Text,Paid out,Paid in,Unit\n2026-01-09,Ticket,2.50,,EUR\n2026-01-12,Refund,,1.50,EUR",
    {
      date: "Booked",
      description: "Text",
      amount_out: "Paid out",
      amount_in: "Paid in",
      currency: "Unit",
    },
  ],
  [
    "one inferred currency",
    "Booked,Memo,Total (EUR)\n2026-01-10,Book,-7.90",
    { date: "Booked", description: "Memo", amount: "Total (EUR)", currency_code: "EUR" },
  ],
] as const)("[control:B11-REPLAY] %s", async (_, text, answer) => {
  const file = readCsv(new TextEncoder().encode(text));
  if (file.kind === "refused") throw Error(file.reason);
  const input = mappingRequest(file);
  if (input.kind === "refused") throw Error(input.reason);
  const result = await provider.extract({
    role: "fast",
    request: input.request,
    schema: mappingAnswerSchema(file.header, currencies),
  });
  expect(result).toEqual({ ok: true, answer });
});
