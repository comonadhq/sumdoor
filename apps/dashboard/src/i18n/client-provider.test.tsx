import { describe, expect, test } from "bun:test";

import { enGB, type MissingMessageReport, selectClientMessages } from "@sumdoor/i18n";
import { useTranslations } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";

import { I18nClientProvider } from "./client-provider";

function MissingKeyProbe({ rawKey }: { readonly rawKey: string }) {
  const t = useTranslations("shell");
  const value: unknown = Reflect.apply(t, undefined, [rawKey]);
  return <span>{typeof value === "string" ? value : ""}</span>;
}

describe("I18nClientProvider missing-message contract [control:i18n-client-provider]", () => {
  const clientMessages = selectClientMessages(enGB);

  test("throws when strict=true on a planted missing key", () => {
    expect(() =>
      renderToStaticMarkup(
        <I18nClientProvider locale="en-GB" messages={clientMessages} strict={true}>
          <MissingKeyProbe rawKey="plantedMissingKey" />
        </I18nClientProvider>,
      ),
    ).toThrow();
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
      key: "shell.plantedMissingKey",
      route: "/transactions",
    });
  });
});
