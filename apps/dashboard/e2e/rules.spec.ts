import { join } from "node:path";

import AxeBuilder from "@axe-core/playwright";
import { expect, type Page } from "@playwright/test";
import { z } from "zod";

import { lane } from "./lane";
import { readBack } from "./ledger-readback";
import { runPsql, signInWithLink, test } from "./sign-in";

const stack = lane();
const owner = "owner@sumdoor.localhost";
const other = "other@sumdoor.localhost";

async function capture(page: Page, prefix: string) {
  await page.evaluate(() => document.fonts.ready);
  await page.emulateMedia({ reducedMotion: "reduce" });
  for (const theme of ["light", "dark"]) {
    await page.evaluate((value) => {
      document.documentElement.classList.remove("light", "dark");
      document.documentElement.classList.add(value);
      document.documentElement.style.colorScheme = value;
    }, theme);
    if (prefix.startsWith("settings-rules")) await accessible(page);
    for (const width of [390, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      const drawer = page.locator('[data-slot="drawer-content"]');
      if (await drawer.isVisible()) {
        await expect
          .poll(() => drawer.evaluate((node) => Math.round(node.getBoundingClientRect().right)))
          .toBe(width);
      }
      const path = join(
        import.meta.dirname,
        "screens",
        prefix + "__" + theme + "__" + width + ".png",
      );
      const bytes = await page.screenshot({
        ...(process.env.SUMDOOR_CAPTURE_SCREENS === "0" ? {} : { path }),
        animations: "disabled",
      });
      expect(bytes.length).toBeLessThanOrEqual(300000);
    }
  }
}
async function accessible(page: Page) {
  const { violations } = await new AxeBuilder({ page }).analyze();
  expect(violations.map((v) => [v.id, v.nodes.map((node) => node.target)])).toEqual([]);
}
test.describe("Rules", { tag: "@lane:a" }, () => {
  test.describe.configure({ timeout: 120000 });
  test("the first match changes only 212 eligible fares", async ({ page }) => {
    await signInWithLink(stack, page, owner);
    await page.goto("/settings/rules");
    await expect(page.getByText("Local journeys")).toBeVisible();
    await expect(page.getByRole("listitem").filter({ hasText: "TFL to Transport" })).toBeVisible();
    await capture(page, "settings-rules");
    const edit = page.getByRole("button", { name: "Edit Rule" }).first();
    await edit.focus();
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByLabel("Rule name")).toHaveValue("TFL to Transport");
    await expect(page).toHaveURL(/sheet=rule.*id=/);
    const primary = dialog.locator('[data-slot="button"][data-variant="default"]');
    await expect(primary).toHaveCount(1);
    await dialog.getByLabel("Rule name").fill("Updated fare");
    await expect.soft(primary).toHaveCount(1);
    await expect.soft(primary.first()).toHaveText("Save Rule");
    await dialog.getByLabel("Rule name").fill("TFL to Transport");
    await expect(primary).toHaveText("Preview changes");
    await capture(page, "settings-rules--state-sheet");
    await dialog.getByRole("button", { name: "Preview changes" }).click();
    await expect(dialog.getByText("212 Transactions would change")).toBeVisible();
    await expect(dialog.getByText(/Locked/)).toBeVisible();
    await expect(dialog.getByText(/Held for review/)).toBeVisible();
    const uuid = /[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}/i;
    expect.soft(await dialog.innerText()).not.toMatch(uuid);
    await expect(dialog.getByRole("button", { name: "Show Transaction IDs" })).toBeVisible();
    await capture(page, "settings-rules--state-preview");
    try {
      const applied = page.waitForResponse(
        (response) =>
          response.url().includes("rules.applyRule") && response.request().method() === "POST",
      );
      await dialog.getByRole("button", { name: "Confirm and apply" }).click();
      await expect(dialog.getByRole("button", { name: "Working…" })).toBeDisabled();
      await expect(dialog.getByText("212 Transactions changed")).toBeVisible({ timeout: 30000 });
      expect(await dialog.innerText()).not.toMatch(uuid);
      await expect(dialog.getByText(/Undo a completed run in Activity/)).toBeVisible();
      await capture(page, "settings-rules--state-result");
      await dialog.getByRole("button", { name: "Show Transaction IDs" }).click();
      await expect(dialog.locator("code")).toHaveCount(10);
      const receipt = z.object({
        result: z.object({ data: z.object({ json: z.object({ runId: z.uuid() }) }) }),
      });
      const response: unknown = await (await applied).json();
      const { runId } = receipt.parse(Array.isArray(response) ? response[0] : response).result.data
        .json;
      const ids = readBack({ kind: "fares", runId });
      const fares = Array.from(
        { length: 214 },
        (_, index) => "00000000-0000-4000-8146-" + String(index + 1).padStart(12, "0"),
      );
      expect(ids.slice(0, 212).sort()).toEqual(fares.slice(0, 212));
      expect(ids.slice(212)).toEqual(fares.slice(212));
      const next = dialog.getByRole("button", { name: "Next IDs" });
      for (let start = 0; start < ids.length; start += 10) {
        if (start > 0) await next.click();
        if (start === 10) await expect(dialog.getByText(/11–20/)).toBeVisible();
        await expect(dialog.locator("code")).toHaveText(ids.slice(start, start + 10));
      }
      await expect(next).toBeDisabled();
      await dialog.getByRole("button", { name: "Done" }).click();
      await expect(dialog).toBeHidden();
      await expect(edit).toBeFocused();
    } finally {
      runPsql(
        stack.dbUrl,
        `update public.transactions set category_id=null,flow_type='uncategorised'
 where id::text like '00000000-0000-4000-8146-%' and category_id=(select id from public.categories where space_id is null and slug='transport')`,
      );
    }
  });
  test("the other Space starts empty and can preview a draft", async ({ page }) => {
    await signInWithLink(stack, page, other);
    await page.goto("/settings/rules");
    await expect(
      page.locator('[data-slot="empty-state"]').getByText(/Create a Rule to/),
    ).toBeVisible();
    await expect(page.getByText("TFL to Transport")).toHaveCount(0);
    await capture(page, "settings-rules--as-other");
    await page.getByRole("button", { name: "New Rule" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("Rule name").fill("Local fares");
    await dialog.getByLabel("Effective from").fill("2026-01-01");
    await dialog.getByLabel("Nice name").fill("Transport");
    await dialog.getByRole("button", { name: "Preview changes" }).click();
    await expect(dialog.getByRole("alert")).toBeVisible();
    await dialog.getByLabel("Value", { exact: true }).fill("TFL");
    const request = page.waitForRequest((req) => req.url().includes("/trpc/rules.preview"));
    await dialog.getByRole("button", { name: "Preview changes" }).click();
    const sent = await request;
    expect(sent.method()).toBe("POST");
    expect(sent.url()).not.toContain("TFL");
    await expect(dialog.getByText("No Transactions would change.")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await page.goto("/settings/categories");
    await expect(page.locator('[data-slot="category-row"]').first()).toBeVisible();
    await capture(page, "settings-categories--as-other");
  });
  test("the saved Merchant stays named when search returns no results", async ({ page }) => {
    const id = crypto.randomUUID();
    runPsql(
      stack.dbUrl,
      `insert into public.rules(id,space_id,name,priority,effective_from,conditions,actions)
      select '${id}',space_id,'Shop fares',0,effective_from,conditions,
        '{"merchantId":"b1800000-0000-4000-8000-000000000001"}' from public.rules
      where id='00000000-0000-4000-8147-000000000001' and space_id in
      (select id from public.spaces where owner_id='00000000-0000-4000-8000-000000000001')`,
    );
    try {
      await signInWithLink(stack, page, owner);
      await page.goto("/settings/rules");
      await page
        .getByRole("listitem")
        .filter({ hasText: "Shop fares" })
        .getByRole("button", { name: "Edit Rule" })
        .click();
      const dialog = page.getByRole("dialog");
      await expect(dialog.locator("#rule-merchant")).toHaveText(/Morning cafe/);
      const searched = page.waitForResponse((res) => res.url().includes("merchants.search"));
      await dialog.getByLabel("Find a Merchant").fill("No such shop");
      await searched;
      await expect(dialog.locator("#rule-merchant")).toHaveText(/Morning cafe/);
      await dialog.getByRole("button", { name: "Preview changes" }).click();
      await expect(dialog.getByText(/Set Merchant to Morning cafe/)).toBeVisible();
    } finally {
      runPsql(
        stack.dbUrl,
        `delete from public.rules where id='${id}' and space_id in (select id from public.spaces where owner_id='00000000-0000-4000-8000-000000000001')`,
      );
    }
  });
  test("shared Settings navigation includes Rules", async ({ page }) => {
    await signInWithLink(stack, page, owner);
    for (const route of [
      "general",
      "appearance",
      "notifications",
      "developer",
      "security",
      "data",
      "categories",
    ]) {
      await page.goto("/settings/" + route);
      await expect(page.getByRole("link", { name: "Rules", exact: true })).toBeVisible();
      if (route === "categories")
        await expect(page.locator('[data-slot="category-row"]').first()).toBeVisible();
      await capture(page, "settings-" + route);
      if (route === "general") await capture(page, "settings");
      if (route === "categories") {
        await page.getByRole("button", { name: "New Category", exact: true }).click();
        await expect(page.getByRole("dialog", { name: "New Category" })).toBeVisible();
        await capture(page, "settings-categories-new");
      }
    }
  });
});
