import { expect, test } from "bun:test";

import { enGB, selectClientMessages } from "@sumdoor/i18n";
import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";

import { FlowTypeChip } from "./flow-type-chip";
import { FLOW_TYPE_MESSAGE_KEYS, FLOW_TYPES } from "./messages";

const chipOf = (flowType: (typeof FLOW_TYPES)[number]) =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale="en-GB" timeZone="UTC" messages={selectClientMessages(enGB)}>
      <FlowTypeChip flowType={flowType} />
    </NextIntlClientProvider>,
  );

function chipText(html: string): string {
  const parts: string[] = [];
  new HTMLRewriter()
    .on('[data-slot="flow-type-chip"]', {
      text(chunk) {
        parts.push(chunk.text);
      },
    })
    .transform(html);
  return parts.join("");
}

test("the list of Flow types holds each Flow type that has a word, once", () => {
  expect(Object.keys(FLOW_TYPE_MESSAGE_KEYS).sort()).toEqual([...FLOW_TYPES].sort());
});

test("[control:B10-S5-CHIP] each Flow type shows its own word and its own tone", () => {
  const shown = FLOW_TYPES.map((flowType) => {
    const html = chipOf(flowType);
    return [/size-2 rounded-full (bg-[a-z-]+)/.exec(html)?.[1], chipText(html)];
  });
  expect(shown).toEqual([
    ["bg-band-income", "Income"],
    ["bg-band-essential", "Essential regular"],
    ["bg-band-discretionary", "Discretionary irregular"],
    ["bg-band-fees", "Fees &amp; interest"],
    ["bg-band-savings", "Savings &amp; investing"],
    ["bg-band-debt", "Debt principal"],
    ["bg-band-refunds", "Refund"],
    ["bg-transfer", "Transfer"],
    ["bg-muted-foreground", "Uncategorised"],
  ]);
});
