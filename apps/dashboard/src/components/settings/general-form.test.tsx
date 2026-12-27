import { expect, spyOn, test } from "bun:test";

import type { AppRouter } from "@sumdoor/api/trpc";
import { enGB, selectClientMessages } from "@sumdoor/i18n";
import { parseSpaceBroadcastEvent } from "@sumdoor/supabase/realtime";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createTRPCClient, getUntypedClient } from "@trpc/client";
import { createTRPCOptionsProxy } from "@trpc/tanstack-react-query";
import { NextIntlClientProvider } from "next-intl";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";

import { formatCurrencyOptions } from "../../lib/onboarding/country-suggestions";
import { createMountedRoot, createTestDom, DomEvent } from "../../test/dom";
import { TRPCProvider } from "../../trpc/client";
import { SettingsGeneralForm } from "./general-form";
import { generalProfileInput, profileRefusal } from "./general-profile";

function formElement(
  status: "running" | "failed",
  to = "EUR",
  client = createTRPCClient<AppRouter>({ links: [] }),
) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } });
  const trpc = createTRPCOptionsProxy<AppRouter>({ client, queryClient });
  const profile = {
    id: "user",
    email: null,
    fullName: "Ada",
    locale: "en-GB",
    timezone: "Europe/London",
    numberFormat: null,
    dateFormat: null,
    onboardedAt: "2026-10-31T00:00:00Z",
    space: {
      id: "space",
      homeCountry: "GB",
      baseCurrency: "GBP",
      baseCurrencyRun: { id: "run", to, status, startedAt: "2026-10-31T00:00:00Z" },
    },
  };
  queryClient.setQueryData(trpc.profile.get.queryKey(), profile);
  const options = {
    countries: [],
    currencies: formatCurrencyOptions(
      [
        { code: "GBP", exponent: 2 },
        { code: "EUR", exponent: 2 },
      ],
      "en-GB",
    ),
  };
  return (
    <NextIntlClientProvider locale="en-GB" timeZone="UTC" messages={selectClientMessages(enGB)}>
      <QueryClientProvider client={queryClient}>
        <TRPCProvider trpcClient={client} queryClient={queryClient}>
          <SettingsGeneralForm {...options} />
        </TRPCProvider>
      </QueryClientProvider>
    </NextIntlClientProvider>
  );
}

test("a running switch keeps the previous Base currency with the Updating chip", () => {
  const html = renderToStaticMarkup(formElement("running"));
  expect(html).toContain("Updating…");
  expect(html).toContain("text-info-ink");
  expect(html).toContain("British Pound (GBP)");
});

test("a failed switch offers both retry and repair", () => {
  const html = renderToStaticMarkup(formElement("failed"));
  expect(html).toContain("Try Euro again");
  expect(html).toContain("Keep British Pound");
  expect(html).toContain("text-danger-ink");
});

test("a failed repair offers one action and replays the current currency after confirmation", async () => {
  const client = createTRPCClient<AppRouter>({ links: [] });
  const mutation = spyOn(getUntypedClient(client), "mutation")
    .mockRejectedValueOnce({
      data: { code: "CONFIRM_REQUIRED", reason: "Repair GBP", confirmToken: "token" },
    })
    .mockResolvedValueOnce({ baseCurrencyRunId: "repair" });
  const dom = createTestDom();
  const container = dom.doc.createElement("div");
  dom.doc.body?.appendChild(container);
  const root = createMountedRoot(createRoot, container);
  try {
    await act(async () => root.render(formElement("failed", "GBP", client)));
    const actions = container
      .querySelector('[role="alert"]')
      ?.parentElement?.querySelectorAll("button");
    expect(actions?.map((button) => button.textContent)).toEqual(["Keep British Pound"]);
    await act(async () => {
      actions?.[0]?.dispatchEvent(new DomEvent("click", { bubbles: true }));
    });
    expect(mutation.mock.calls.map(([path, input]) => [path, input])).toEqual([
      ["profile.update", { baseCurrency: "GBP" }],
    ]);
    const dialog = dom.doc.querySelector('[role="dialog"]');
    expect(dialog?.textContent).toContain("Repair GBP");
    const confirm = dialog
      ?.querySelectorAll("button")
      .find((button) => button.textContent === "Confirm");
    await act(async () => {
      confirm?.dispatchEvent(new DomEvent("click", { bubbles: true }));
    });
    expect(mutation.mock.calls.map(([path, input]) => [path, input])).toEqual([
      ["profile.update", { baseCurrency: "GBP" }],
      ["profile.update", { baseCurrency: "GBP", confirmToken: "token" }],
    ]);
  } finally {
    await act(async () => root.unmount());
    dom.restore();
    mutation.mockRestore();
  }
});

test("the Space channel accepts a Base currency run broadcast", () => {
  const event = parseSpaceBroadcastEvent({
    payload: { table: "base_currency_runs", operation: "UPDATE", record: { id: "run" } },
  });
  expect(event?.table).toBe("base_currency_runs");
});

test("onboarding tells the User where to change Base currency later", () => {
  expect(Object.values(enGB.onboarding.baseCurrency).join(" ")).not.toContain("B12");
  expect(Object.values(enGB.onboarding.baseCurrency).join(" ")).toContain("Settings");
});

test("an unchanged currency cannot turn a name edit into a repair", () => {
  const fields = { fullName: " Ada ", baseCurrency: "GBP" };
  expect(generalProfileInput(fields, "GBP")).toEqual({ fullName: "Ada" });
  expect(generalProfileInput(fields, "EUR")).toEqual({ fullName: "Ada", baseCurrency: "GBP" });
});

test("a confirmation preserves the effect and every original field for replay", () => {
  const input = {
    fullName: "Ada",
    locale: "fr-FR",
    homeCountry: "FR",
    timezone: "Europe/Paris",
    baseCurrency: "EUR",
  };
  const challenge = {
    code: "CONFIRM_REQUIRED",
    reason: "Exact server effect",
    confirmToken: "token",
  } as const;
  expect(profileRefusal(challenge, input)).toEqual({
    kind: "confirm",
    effect: challenge.reason,
    to: "EUR",
    replay: { ...input, confirmToken: "token" },
  });
  expect(profileRefusal({ code: "CONFIRM_REQUIRED", reason: "Missing token" }, input).kind).toBe(
    "saveError",
  );
});

test("only a currency conflict reports an open run", () => {
  const input = { baseCurrency: "EUR" };
  expect(profileRefusal({ code: "CONFLICT", reason: "recompute_open" }, input).kind).toBe(
    "recomputeOpen",
  );
  expect(profileRefusal({ code: "CONFLICT", reason: "onboarding_incomplete" }, input).kind).toBe(
    "saveError",
  );
  expect(profileRefusal({ code: "SERVICE_UNAVAILABLE" }, input).kind).toBe("switchUnavailable");
});
