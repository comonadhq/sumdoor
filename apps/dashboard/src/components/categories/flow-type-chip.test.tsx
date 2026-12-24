import { expect, test } from "bun:test";

import { enGB, selectClientMessages } from "@sumdoor/i18n";
import { renderToStaticMarkup } from "react-dom/server";

import { I18nClientProvider } from "../../i18n/client-provider";
import { FlowTypeChip } from "./flow-type-chip";
import { FLOW_TYPES } from "./messages";

const chipOf = (flowType: (typeof FLOW_TYPES)[number]) =>
  renderToStaticMarkup(
    <I18nClientProvider locale="en-GB" messages={selectClientMessages(enGB)} strict={true}>
      <FlowTypeChip flowType={flowType} />
    </I18nClientProvider>,
  );

test("[control:B10-S5-CHIP] each Flow type shows its own word and its own tone", () => {
  const shown = FLOW_TYPES.map((flowType) => {
    const html = chipOf(flowType);
    return [/size-2 rounded-full (bg-[a-z-]+)/.exec(html)?.[1], html.replace(/<[^>]+>/g, "")];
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
