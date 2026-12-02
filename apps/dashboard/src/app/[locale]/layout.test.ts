import { describe, expect, test } from "bun:test";

import { renderToStaticMarkup } from "react-dom/server";

import LocaleLayout from "./layout";

async function firstPaintClasses(systemIsDark: boolean): Promise<string[]> {
  const layout = await LocaleLayout({
    children: null,
    params: Promise.resolve({ locale: "en-GB" }),
  });
  const script = /<script>([\s\S]*?)<\/script>/.exec(renderToStaticMarkup(layout))?.[1] ?? "";
  const classes = new Set<string>();
  const documentElement = {
    classList: {
      add: (...names: string[]) => {
        for (const name of names) classes.add(name);
      },
      remove: (...names: string[]) => {
        for (const name of names) classes.delete(name);
      },
    },
    setAttribute: () => {},
    style: {},
  };
  new Function("document", "localStorage", "window", script)(
    { documentElement },
    { getItem: () => null },
    { matchMedia: () => ({ matches: systemIsDark }) },
  );
  return [...classes];
}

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

  test("puts the Geist and Geist Mono variables on <html>, where the font roles read them", async () => {
    const layout = await LocaleLayout({
      children: null,
      params: Promise.resolve({ locale: "en-GB" }),
    });

    expect(layout).toMatchObject({
      type: "html",
      props: { className: "variable--font-geist-sans variable--font-geist-mono" },
    });
  });

  test.each([
    [true, "dark"],
    [false, "light"],
  ])(
    "with no stored choice, the first paint follows a system that is dark: %p, as the .%s class",
    async (systemIsDark, theme) => {
      expect(await firstPaintClasses(systemIsDark)).toEqual([theme]);
    },
  );
});
