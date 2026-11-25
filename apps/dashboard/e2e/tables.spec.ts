import AxeBuilder from "@axe-core/playwright";
import { expect } from "@playwright/test";
import { lane } from "./lane";
import { signInWithLink, test } from "./sign-in";

test.describe("tables kit (B06/S4b)", { tag: "@lane:spine" }, () => {
  test("virtualises 10,000 rows, persists hidden/resized/reordered columns across reload with no first-paint shift, pins sticky columns, blocks row clicks on drag, shows bulk bar, and passes axe", async ({
    page,
    mintedUser,
  }) => {
    const stack = lane();
    await signInWithLink(stack, page, mintedUser.email);
    await page.setViewportSize({ width: 1100, height: 900 });
    await page.goto("/design-system");

    const tableRoot = page.locator('[data-table-id="design-system-demo"]');
    const table = tableRoot.locator('[data-slot="data-table"]');
    const scrollBox = tableRoot.locator('[data-slot="data-table-scroll"]');

    await expect(table).toBeVisible();
    await expect(table).toHaveAttribute("aria-rowcount", "10001");

    const renderedRowCount = await table.locator('[data-slot="data-table-row"]').count();
    expect(renderedRowCount).toBeGreaterThan(5);
    expect(renderedRowCount).toBeLessThan(60);

    await scrollBox.evaluate((el) => {
      el.scrollTop = 45 * 200;
    });
    await expect
      .poll(async () => {
        const firstVisible = await table
          .locator('[data-slot="data-table-row"]')
          .first()
          .getAttribute("data-row-index");
        return Number(firstVisible ?? "0");
      })
      .toBeGreaterThan(150);

    await scrollBox.evaluate((el) => {
      el.scrollTop = 0;
    });
    await expect(table.locator('[data-row-id="row-00001"]')).toBeVisible();

    const dateLeftBefore = await table
      .locator('th[data-column-id="date"]')
      .evaluate((el) => Math.round(el.getBoundingClientRect().left));
    const descLeftBefore = await table
      .locator('th[data-column-id="description"]')
      .evaluate((el) => Math.round(el.getBoundingClientRect().left));

    await scrollBox.evaluate((el) => {
      el.scrollLeft = 240;
    });
    await expect.poll(() => scrollBox.evaluate((el) => el.scrollLeft)).toBeGreaterThan(100);

    const dateLeftAfter = await table
      .locator('th[data-column-id="date"]')
      .evaluate((el) => Math.round(el.getBoundingClientRect().left));
    const descLeftAfter = await table
      .locator('th[data-column-id="description"]')
      .evaluate((el) => Math.round(el.getBoundingClientRect().left));
    expect(dateLeftAfter).toBe(dateLeftBefore);
    expect(descLeftAfter).toBe(descLeftBefore);

    await scrollBox.evaluate((el) => {
      el.scrollLeft = 0;
    });

    await tableRoot.locator('[data-slot="table-columns-trigger"]').click();
    await page.getByRole("checkbox", { name: "Notes" }).click();
    await page.keyboard.press("Escape");
    await expect(table.locator('th[data-column-id="notes"]')).toHaveCount(0);

    const accountResize = table.locator('[data-column-resize="account"]');
    const accountBefore = await table
      .locator('th[data-column-id="account"]')
      .evaluate((el) => Math.round(el.getBoundingClientRect().width));
    const resizeBox = await accountResize.boundingBox();
    expect(resizeBox).not.toBeNull();
    if (resizeBox !== null) {
      await page.mouse.move(resizeBox.x + resizeBox.width / 2, resizeBox.y + resizeBox.height / 2);
      await page.mouse.down();
      await page.mouse.move(resizeBox.x + 60, resizeBox.y + resizeBox.height / 2, { steps: 6 });
      await page.mouse.up();
    }
    const accountAfter = await table
      .locator('th[data-column-id="account"]')
      .evaluate((el) => Math.round(el.getBoundingClientRect().width));
    expect(accountAfter).toBeGreaterThan(accountBefore + 30);

    const statusDrag = table.locator('[data-column-drag="status"]');
    const accountHeader = table.locator('th[data-column-id="account"]');
    const statusBox = await statusDrag.boundingBox();
    const accountBox = await accountHeader.boundingBox();
    expect(statusBox).not.toBeNull();
    expect(accountBox).not.toBeNull();
    if (statusBox !== null && accountBox !== null) {
      await page.mouse.move(statusBox.x + statusBox.width / 2, statusBox.y + statusBox.height / 2);
      await page.mouse.down();
      await page.mouse.move(
        accountBox.x + accountBox.width / 2,
        accountBox.y + accountBox.height / 2,
        { steps: 8 },
      );
      await page.mouse.up();
    }

    await expect(page.locator('[data-slot="demo-row-sheet"]')).toHaveCount(0);

    const orderBeforeReload = await table
      .locator("thead th[data-column-id]")
      .evaluateAll((els) => els.map((el) => el.getAttribute("data-column-id")));
    expect(orderBeforeReload.indexOf("status")).toBeLessThan(orderBeforeReload.indexOf("account"));

    await page.reload();
    const reloadedTable = page.locator(
      '[data-table-id="design-system-demo"] [data-slot="data-table"]',
    );
    await expect(reloadedTable).toBeVisible();
    await expect(reloadedTable.locator('th[data-column-id="notes"]')).toHaveCount(0);

    const accountAfterReload = await reloadedTable
      .locator('th[data-column-id="account"]')
      .evaluate((el) => Math.round(el.getBoundingClientRect().width));
    expect(Math.abs(accountAfterReload - accountAfter)).toBeLessThanOrEqual(2);

    const orderAfterReload = await reloadedTable
      .locator("thead th[data-column-id]")
      .evaluateAll((els) => els.map((el) => el.getAttribute("data-column-id")));
    expect(orderAfterReload).toEqual(orderBeforeReload);

    const row1 = reloadedTable.locator('[data-row-id="row-00001"]');
    await row1.locator('td[data-column-id="select"] [role="checkbox"]').click();
    await expect(page.locator('[data-slot="demo-row-sheet"]')).toHaveCount(0);
    await expect(page.locator('[data-slot="table-bulk-bar"]')).toBeVisible();
    await expect(page.locator('[data-slot="table-bulk-count"]')).toHaveText("1 row selected");

    await row1.locator('td[data-column-id="description"]').click();
    await expect(page.locator('[data-slot="demo-row-sheet"]')).toContainText("row-00001");

    const lightAxe = await new AxeBuilder({ page })
      .include('[data-table-id="design-system-demo"]')
      .analyze();
    expect(lightAxe.violations).toEqual([]);
  });
});
