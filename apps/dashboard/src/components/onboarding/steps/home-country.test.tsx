import { expect, test } from "bun:test";

import type { AppRouter } from "@sumdoor/api/trpc";
import { enGB, selectClientMessages } from "@sumdoor/i18n";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createTRPCClient } from "@trpc/client";
import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";

import {
  formatCountryOptions,
  formatCurrencyOptions,
} from "../../../lib/onboarding/country-suggestions";
import { TRPCProvider } from "../../../trpc/client";
import { HomeCountryStep } from "./home-country";

test("the sample amount of the onboarding step shows no sign and keeps the inflow colour", () => {
  const queryClient = new QueryClient();
  const markup = renderToStaticMarkup(
    <QueryClientProvider client={queryClient}>
      <TRPCProvider
        trpcClient={createTRPCClient<AppRouter>({ links: [] })}
        queryClient={queryClient}
      >
        <NextIntlClientProvider locale="en-GB" messages={selectClientMessages(enGB)} timeZone="UTC">
          <HomeCountryStep
            countries={formatCountryOptions(
              [
                {
                  code: "GB",
                  currencyDefault: "GBP",
                  localeDefault: "en-GB",
                  timezoneDefault: "Europe/London",
                },
              ],
              "en-GB",
            )}
            currencies={formatCurrencyOptions([{ code: "GBP", exponent: 2 }], "en-GB")}
            ipCountryHeader={null}
            initialCountry="GB"
            initialLocale="en-GB"
            initialTimezone="Europe/London"
            onComplete={() => {}}
          />
        </NextIntlClientProvider>
      </TRPCProvider>
    </QueryClientProvider>,
  );
  const sample =
    /data-slot="onboarding-sample-number"><span data-slot="amount" class="([^"]*)"[^>]*><span aria-hidden="true">([^<]*)</.exec(
      markup,
    );
  expect(sample?.[2]).toBe("£1,234.50");
  expect(sample?.[1]?.split(" ")).toContain("text-inflow");
});
