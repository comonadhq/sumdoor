import { describe, expect, test } from "bun:test";

import { enGB, type MissingMessageReport, selectClientMessages } from "@sumdoor/i18n";
import { useTimeZone, useTranslations } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";

import { I18nClientProvider } from "./client-provider";

function MissingKeyProbe({ rawKey }: { readonly rawKey: string }) {
  const t = useTranslations("shell");
  const value: unknown = Reflect.apply(t, undefined, [rawKey]);
  return <span>{typeof value === "string" ? value : ""}</span>;
}

function TimeZoneProbe() {
  const t = useTranslations("shell");
  const timeZone = useTimeZone();
  return (
    <span>
      {t("command.trigger")} {timeZone}
    </span>
  );
}

describe("I18nClientProvider time zone [control:i18n-client-provider]", () => {
  test("renders the first server render of the process in Etc/UTC and reports no error", () => {
    const reports: MissingMessageReport[] = [];
    const html = renderToStaticMarkup(
      <I18nClientProvider
        locale="en-GB"
        messages={selectClientMessages(enGB)}
        strict={false}
        report={(entry) => reports.push(entry)}
      >
        <TimeZoneProbe />
      </I18nClientProvider>,
    );
    expect(reports).toEqual([]);
    expect(html).toBe("<span>Search Etc/UTC</span>");
  });
});

describe("I18nClientProvider missing-message contract [control:i18n-client-provider]", () => {
  const clientMessages = selectClientMessages(enGB);

  test("throws MISSING_MESSAGE when strict=true on a planted missing key", () => {
    expect(() =>
      renderToStaticMarkup(
        <I18nClientProvider locale="en-GB" messages={clientMessages} strict={true}>
          <MissingKeyProbe rawKey="plantedMissingKey" />
        </I18nClientProvider>,
      ),
    ).toThrow("MISSING_MESSAGE: shell.plantedMissingKey (en-GB)");
  });

  test("reports the missing key and renders an empty string, never the key path, when strict=false", () => {
    const reports: MissingMessageReport[] = [];
    const html = renderToStaticMarkup(
      <I18nClientProvider
        locale="en-GB"
        messages={clientMessages}
        strict={false}
        route="/transactions"
        report={(entry) => reports.push(entry)}
      >
        <MissingKeyProbe rawKey="plantedMissingKey" />
      </I18nClientProvider>,
    );
    expect(html).toBe("<span></span>");
    expect(html).not.toContain("plantedMissingKey");
    expect(reports.length).toBe(1);
    expect(reports[0]).toMatchObject({
      code: "MISSING_MESSAGE",
      key: "shell.plantedMissingKey",
      route: "/transactions",
    });
  });
});
