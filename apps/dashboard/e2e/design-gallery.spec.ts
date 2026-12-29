import AxeBuilder from "@axe-core/playwright";
import { expect, type Page } from "@playwright/test";
import { enGB } from "@sumdoor/i18n";

import { galleryMarks } from "../src/app/[locale]/(app)/design-system/logo-fixtures";
import { lane } from "./lane";
import { signInWithLink, test } from "./sign-in";

async function logoFixtures(page: Page) {
  const requests: string[] = [];
  await page.route("https://cdn.brandfetch.io/**", async (route) => {
    const url = route.request().url();
    requests.push(url);
    if (new URL(url).pathname.startsWith("/orbit.invalid/")) {
      await route.fulfill({
        contentType: "image/webp",
        body: Buffer.from(galleryMarks.orbit.slice("data:image/webp;base64,".length), "base64"),
      });
    } else {
      await route.fulfill({ status: 404 });
    }
  });
  return requests;
}

test.describe("design-system gallery", { tag: "@lane:spine" }, () => {
  test("[control:B18-GALLERY] renders measured tokens, primitives, chart twin, USD minus accessible text, and passes axe in both themes", async ({
    page,
    mintedUser,
  }) => {
    const stack = lane();
    await signInWithLink(stack, page, mintedUser.email);
    const requests = await logoFixtures(page);
    await page.goto("/design-system");

    const copy = enGB.ui.merchantLogos;
    const logos = page.getByRole("region", { name: copy.heading });
    const browser = logos.getByRole("img", { name: copy.orbit });
    await expect(browser).toHaveAttribute(
      "src",
      "https://cdn.brandfetch.io/orbit.invalid/w/128/h/128/fallback/404/icon?c=gallery%2Fdemo",
    );
    await expect(browser).toHaveAttribute("loading", "lazy");
    await expect(browser).toHaveAttribute("referrerpolicy", "origin");
    await expect(logos.getByRole("img", { name: copy.clay })).toHaveText("CS");
    await expect(logos.getByRole("img", { name: copy.grove }).first()).toHaveText("GC");
    await expect(logos.locator("img")).toHaveCount(4);

    await expect(page.getByRole("heading", { name: "Design system", level: 1 })).toBeVisible();
    await expect(page.locator('[data-token="--background"]')).toBeVisible();
    await expect(page.locator('[data-token="--band-income"]')).toBeVisible();
    await expect(page.locator('[data-token="--inflow"]')).toBeVisible();

    const usdOutflow = page.getByTestId("usd-outflow");
    await expect(usdOutflow).toContainText("minus");

    const chartShell = page.getByRole("region", {
      name: "Monthly cash allocation across six bands in GBP",
    });
    await expect(chartShell).toBeVisible();
    await expect(chartShell.locator("svg").first()).toBeVisible();
    await expect(chartShell.locator('[data-slot="chart-skeleton"]')).toHaveCount(0);

    const twin = chartShell.locator('[data-slot="data-table-twin"]');
    await twin.locator("summary").click();
    await expect(twin.getByRole("cell", { name: "Income", exact: true })).toBeVisible();

    const reconciledCheckbox = page.getByRole("checkbox", { name: "Reconciled (4px corners)" });
    await expect(reconciledCheckbox).toHaveAttribute("aria-checked", "true");
    await reconciledCheckbox.click();
    await expect(reconciledCheckbox).toHaveAttribute("aria-checked", "false");

    const privateSwitch = page.getByRole("switch", { name: "Private mode" });
    await expect(privateSwitch).toHaveAttribute("aria-checked", "true");
    await privateSwitch.click();
    await expect(privateSwitch).toHaveAttribute("aria-checked", "false");

    const cashRadio = page.getByRole("radio", { name: "Cash basis" });
    await cashRadio.click();
    await expect(cashRadio).toHaveAttribute("aria-checked", "true");

    await page.getByRole("tab", { name: "Rules" }).click();
    await expect(page.getByText("Keyboard focus uses the ink ring with 2px offset.")).toBeVisible();

    await page.getByRole("button", { name: "Not available" }).click();
    await expect(page.getByText("No FX rate published for 2026-10-01")).toBeVisible();
    await page.keyboard.press("Escape");

    await page.getByRole("button", { name: "Light", exact: true }).click();
    await expect(page.locator("html")).not.toHaveClass(/\bdark\b/);
    const lightAxe = await new AxeBuilder({ page }).analyze();
    expect(lightAxe.violations).toEqual([]);

    await page.getByRole("button", { name: "Dark", exact: true }).click();
    await expect(page.locator("html")).toHaveClass(/\bdark\b/);
    const darkAxe = await new AxeBuilder({ page }).analyze();
    expect(darkAxe.violations).toEqual([]);

    const boxes = await browser.evaluate(async (image: HTMLImageElement) => {
      const canvas = document.createElement("canvas");
      const sizes = [];
      for (const [width, height] of [
        [256, 128],
        [1, 256],
      ] as const) {
        canvas.width = width;
        canvas.height = height;
        image.src = canvas.toDataURL("image/webp");
        await image.decode();
        const box = image.getBoundingClientRect();
        sizes.push([box.width, box.height]);
      }
      return sizes;
    });
    expect(boxes).toEqual([
      [40, 40],
      [40, 40],
    ]);
    await expect(browser).toHaveCSS("object-fit", "contain");
    for (const [name, initials] of [
      [copy.grove, "GC"],
      [copy.fold, "FP"],
      [copy.tide, "TL"],
      [copy.orbit, "OC"],
    ] as const) {
      const logo = logos.getByRole("img", { name }).last();
      await expect(logo).toHaveAttribute("src", /.+/);
      await logo.dispatchEvent("error");
      await expect(logo).toHaveText(initials);
    }
    await expect(logos.locator("img")).toHaveCount(0);
    expect(requests).toEqual([
      "https://cdn.brandfetch.io/orbit.invalid/w/128/h/128/fallback/404/icon?c=gallery%2Fdemo",
    ]);
  });
});
