import { describe, expect, test } from "bun:test";
import LocaleLayout from "./layout";

describe("LocaleLayout", () => {
  test("answers not found for a locale that is not en-GB", async () => {
    const layout = LocaleLayout({ children: null, params: Promise.resolve({ locale: "fr-FR" }) });

    await expect(layout).rejects.toMatchObject({ digest: "NEXT_HTTP_ERROR_FALLBACK;404" });
  });

  test("renders en-GB as the language of the document", async () => {
    const layout = await LocaleLayout({
      children: null,
      params: Promise.resolve({ locale: "en-GB" }),
    });

    expect(layout).toMatchObject({ type: "html", props: { lang: "en-GB" } });
  });
});
