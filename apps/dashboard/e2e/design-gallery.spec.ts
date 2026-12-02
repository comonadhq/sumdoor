import AxeBuilder from "@axe-core/playwright";
import { expect } from "@playwright/test";

import { lane } from "./lane";
import { signInWithLink, test } from "./sign-in";

test.describe("design-system gallery", { tag: "@lane:spine" }, () => {
  test("renders measured tokens, primitives, chart twin, USD minus accessible text, and passes axe in both themes", async ({
    page,
    mintedUser,
  }) => {
    const stack = lane();
    await signInWithLink(stack, page, mintedUser.email);
    await page.goto("/design-system");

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

    const twin = page.locator('[data-slot="data-table-twin"]');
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
  });
});
