import { join } from "node:path";

import AxeBuilder from "@axe-core/playwright";
import { expect, type Page } from "@playwright/test";

import { galleryMarks } from "../src/app/[locale]/(app)/design-system/logo-fixtures";
import { lane } from "./lane";
import { signInWithLink, test } from "./sign-in";

const stack = lane();
const gallery = (page: Page) => page.getByTestId("sankey-gallery");
const charts = (page: Page) => gallery(page).locator('[data-slot="chart-shell"]');

async function capture(page: Page) {
  await page.evaluate(() => document.fonts.ready);
  await page.emulateMedia({ reducedMotion: "reduce" });
  for (const table of await gallery(page).locator("summary").all()) await table.click();
  for (const theme of ["light", "dark"]) {
    await page.getByRole("button", { name: theme, exact: false }).first().click();
    await expect(page.locator("html")).toHaveClass(new RegExp(theme));
    for (const width of [390, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      const height = await gallery(page).evaluate((el) =>
        Math.ceil(el.getBoundingClientRect().height),
      );
      await page.setViewportSize({ width, height: height + 48 });
      await gallery(page).evaluate((el) =>
        el.scrollIntoView({ block: "center", behavior: "instant" }),
      );
      for (const container of await gallery(page).locator('[data-slot="table-container"]').all()) {
        expect(await container.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
      }
      const { violations } = await new AxeBuilder({ page }).analyze();
      expect(
        violations.map((v) => [v.id, v.nodes.map((n) => n.target)]),
        theme + " " + width,
      ).toEqual([]);
      const path = join(
        import.meta.dirname,
        "screens",
        "design-system__" + theme + "__" + width + ".png",
      );
      const bytes = await page.screenshot({
        ...(process.env.SUMDOOR_CAPTURE_SCREENS === "0" ? {} : { path }),
        animations: "disabled",
      });
      expect(bytes.length).toBeLessThanOrEqual(300000);
    }
  }
}

test.describe("Sankey gallery", { tag: "@lane:a" }, () => {
  test.describe.configure({ timeout: 180000 });
  test("[control:S3-GALLERY] both layouts expose one keyboard, drawer and privacy contract", async ({
    page,
    mintedUser,
  }) => {
    await signInWithLink(stack, page, mintedUser.email);
    if (process.env.VERCEL_ENV === "production") {
      const response = await page.goto("/design-system");
      expect(response?.status()).toBe(404);
      await expect(gallery(page)).toHaveCount(0);
      return;
    }
    await page.goto("about:blank");
    await page.route("https://cdn.brandfetch.io/**", (route) =>
      route.fulfill({
        contentType: "image/webp",
        body: Buffer.from(galleryMarks.orbit.split(",")[1] ?? "", "base64"),
      }),
    );
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (message) => {
      if (message.type() === "error" || /hydrat/i.test(message.text())) errors.push(message.text());
    });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/design-system");
    const section = gallery(page);
    await expect(charts(page)).toHaveCount(2);
    await expect(section.locator('[data-flow-kind="node"]')).toHaveCount(12);
    await section.getByRole("button", { name: "October" }).focus();
    await page.keyboard.press("Tab");
    await expect(section.locator('[data-flow-kind="node"]').first()).toBeFocused();
    const descriptions = [];
    for (const chart of await charts(page).all()) {
      const anchors = chart.locator("svg a");
      const nodes = chart.locator('[data-flow-kind="node"]');
      const links = chart.locator('[data-flow-kind="link"]');
      const tooltip = chart.locator('[data-slot="sankey-tooltip"]');
      await expect(nodes).toHaveCount(6);
      await expect(links).toHaveCount(5);
      await expect(chart).toHaveAccessibleName(/October.*£3,000.00/);
      await expect(chart.locator('[data-slot="chart-canvas"] [tabindex="0"]')).toHaveCount(1);
      descriptions.push({
        anchors: await anchors.evaluateAll((els) =>
          els.map((el) => [el.getAttribute("data-flow-id"), el.ariaLabel, el.getAttribute("href")]),
        ),
        table: await chart.locator("tbody tr").allTextContents(),
      });
      await nodes.first().focus();
      await page.keyboard.press("ArrowRight");
      await expect(nodes.nth(1)).toBeFocused();
      await expect(nodes.nth(1)).toHaveAttribute("tabindex", "0");
      await expect(nodes.first()).toHaveCSS("opacity", "1");
      await expect(nodes.nth(2)).toHaveCSS("opacity", "0.25");
      await expect(links.nth(1)).toHaveCSS("opacity", "0.25");
      await page.keyboard.press("Enter");
      await expect(section.locator("output")).toHaveText("Selected Essentials");
      await page.keyboard.press("Escape");
      await expect(section.locator("output")).toBeEmpty();
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("ArrowRight");
      await expect(tooltip).toContainText("Money that stayed");
      await expect(tooltip).toContainText("£900.00");
      await expect(tooltip).toContainText("30% of income");
      await expect(tooltip).toContainText("+50% from last month");
      await page.keyboard.press("m");
      await expect(section.locator('[data-slot="amount"]')).toHaveCount(22);
      await expect(tooltip).toContainText("Hidden amount");
      expect(await section.evaluate((el) => el.outerHTML)).not.toMatch(
        /£|3,000|1,500|30% of income|50% from last month/,
      );
      await page.keyboard.press("m");
      await expect(tooltip).toContainText("£900.00");
      await expect(links.first()).toHaveAttribute("href", "#transactions-rent");
      await nodes.last().focus();
      await page.keyboard.press("ArrowRight");
      await expect(links.first()).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(section.locator("output")).toHaveText("Selected Salary to Essentials");
      await page.keyboard.press("Escape");
      await nodes.nth(2).hover();
      await expect(tooltip).toContainText("£600.00");
      await expect(nodes.nth(1)).toHaveCSS("opacity", "0.25");
      await page.mouse.move(0, 0);
    }
    expect(descriptions[0]).toEqual(descriptions[1]);
    await page.locator("#gallery-account-name").press("m");
    await expect(charts(page).first()).toHaveAccessibleName(/£3,000/);
    await section.getByRole("button", { name: "August" }).click();
    await expect(section.locator('[data-flow-kind="node"]')).toHaveCount(10);
    await expect(section.locator("svg g[aria-hidden=true]")).toHaveCount(0);
    await section.getByRole("button", { name: "September" }).click();
    await expect(section.locator('[data-flow-kind="node"]')).toHaveCount(12);
    await section.getByRole("button", { name: "October" }).click();
    await expect(section.getByRole("link", { name: /£900\.00/ })).toHaveCount(4);
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
    const primary = charts(page).first();
    const kept = primary.locator('[data-flow-id="band:kept_in_accounts"] path');
    const start = await kept.getAttribute("d");
    const prior = await kept.elementHandle();
    await section.getByRole("button", { name: "September" }).click();
    await expect.poll(() => kept.getAttribute("d")).not.toBe(start);
    expect(await prior.evaluate((node) => node.isConnected)).toBe(true);
    await primary.evaluate((el) => {
      const observer = new MutationObserver(() => {
        if (
          el.querySelector("svg > g[aria-hidden=true]") &&
          el.querySelectorAll("svg > g").length === 2
        ) {
          el.setAttribute("data-crossfade-observed", "yes");
          observer.disconnect();
        }
      });
      observer.observe(el, { childList: true, attributes: true, subtree: true });
    });
    await section.getByRole("button", { name: "August" }).click();
    await expect(primary).toHaveAttribute("data-crossfade-observed", "yes");
    await expect(primary.locator("svg > g")).toHaveCount(1);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await section.getByRole("button", { name: "October" }).click();
    await expect(section.locator('[data-flow-kind="node"]')).toHaveCount(12);
    await page.mouse.move(0, 0);
    await capture(page);
    expect(errors).toEqual([]);
  });
});
