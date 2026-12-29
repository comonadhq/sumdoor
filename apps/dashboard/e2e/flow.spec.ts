import { expect, type Page } from "@playwright/test";
import { login, registerSankey, withSpace } from "@sumdoor/e2e/sankey";

import { otherReports, reports } from "./fixtures/csv-reports";
import { mailbox, snapshot, spaces } from "./fixtures/csv-space";
import { importStatement, pick } from "./fixtures/statement";
import { test } from "./sign-in";

function browserErrors(page: Page) {
  const errors: string[] = [];
  const refused = new Map<string, number>();
  page.on("response", (response) => {
    const route = new URL(response.url()).pathname;
    if (
      (route === "/trpc/imports.create" && response.status() === 409) ||
      ((route === "/trpc/imports.preview" || route === "/trpc/reports.sankey") &&
        response.status() === 403)
    )
      refused.set(response.url(), response.status());
  });
  page.on("pageerror", (error) => errors.push(error.name));
  page.on("console", (message) => {
    const status = refused.get(message.location().url);
    if (
      status &&
      message
        .text()
        .startsWith("Failed to load resource: the server responded with a status of " + status)
    )
      return;
    if (message.type() === "error" || /hydrat/i.test(message.text())) errors.push(message.type());
  });
  return errors;
}

function refusal(page: Page, procedure: string) {
  return page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/trpc/" + procedure &&
      response.request().method() !== "OPTIONS",
  );
}

test.use({ trace: "off", screenshot: "off" });
registerSankey((name, run) => {
  test(name, { tag: "@lane:a" }, async ({ page, browser }) => {
    test.setTimeout(120000);
    const errors = browserErrors(page);
    await run({
      ...spaces,
      ...mailbox(page),
      snapshot,
      async importStatement() {
        await page.goto("/import");
        return importStatement(page);
      },
      async replay() {
        await page.getByRole("button", { name: "Start again" }).click();
        await pick(page, "statement");
        await page.getByRole("button", { name: "Choose accounts" }).click();
        const refused = refusal(page, "imports.create");
        await page.getByRole("button", { name: "Preview transactions" }).click();
        expect((await refused).status()).toBe(409);
        await expect(
          page.getByText("This file has already been imported into that account."),
        ).toBeVisible();
      },
      async reports(user, rows, batch) {
        const sheet = await reports(page, user.id, rows);
        const context = await browser.newContext({ baseURL: new URL(sheet).origin });
        try {
          const other = await context.newPage();
          const foreignErrors = browserErrors(other);
          await withSpace(spaces, async (foreign) => {
            expect(foreign.id).not.toBe(user.id);
            await Promise.all([login(foreign.email, mailbox(other)), page.reload()]);
            const preview = refusal(other, "imports.preview");
            await other.goto("/import?batch=" + batch);
            expect((await preview).status()).toBe(403);
            await expect(other.getByText("This import is unavailable.")).toBeVisible();
            await expect(other.getByText("Workshop refund")).toHaveCount(0);
            const denied = other.waitForResponse(
              (response) =>
                response.url().includes("/trpc/reports.sankey") &&
                response.url().includes("drill") &&
                response.request().method() === "GET",
            );
            await other.goto(sheet);
            expect((await denied).status()).toBe(403);
            await expect(other.getByText("This allocation could not load.")).toBeVisible({
              timeout: 15000,
            });
            await expect(other.locator("[data-transaction]")).toHaveCount(0);
            await expect(other.locator('[data-slot="flow"]')).toContainText(
              "No money moved in this period.",
            );
            await expect(other.locator("body")).not.toContainText("€42.00");
            await Promise.all([
              otherReports(other),
              expect(page.locator('[data-widget-id="money_flow"]')).toContainText("€42.00"),
            ]);
          });
          errors.push(...foreignErrors);
        } finally {
          await context.close();
        }
      },
    });
    expect(errors).toEqual([]);
  });
});
