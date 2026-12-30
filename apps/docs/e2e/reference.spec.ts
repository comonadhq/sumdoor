import { statSync } from "node:fs";
import { join } from "node:path";

import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";

import openapi from "../../api/src/__snapshots__/openapi.json" with { type: "json" };
import tools from "../../api/src/mcp/tools.snapshot.json" with { type: "json" };

const origin = "http://127.0.0.1:3533";
const operations = Object.entries(openapi.paths).flatMap(([path, methods]) =>
  Object.entries(methods).map(([method, op]) => ({
    id: op.operationId,
    rest: `${method.toUpperCase()} ${path}`,
  })),
);

async function watchErrors(page: Page) {
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(err.message));
  page.on("console", (msg) => {
    if (msg.type() === "error" || /hydration|hydrated/i.test(msg.text())) errors.push(msg.text());
  });
  page.on("response", (response) => {
    if (response.status() >= 400) errors.push(String(response.status()) + " " + response.url());
  });
  await page.route("**/*", (route) => {
    if (
      route
        .request()
        .url()
        .startsWith(origin + "/")
    )
      return route.continue();
    errors.push("Unexpected request " + route.request().url());
    return route.abort();
  });
  return errors;
}

async function checkPage(page: Page, name?: string) {
  for (const frame of page.frames()) {
    await expect
      .poll(() =>
        frame.evaluate(() => {
          const controls = [
            ...document.querySelectorAll(
              "button, input, .tool-list a, [data-scalar-operation] h3 > div, .scalar-code-block .custom-scroll",
            ),
          ];
          return {
            extraWidth: document.documentElement.scrollWidth - innerWidth,
            clipped: controls
              .filter((element) => {
                const box = element.getBoundingClientRect();
                if (box.width <= 1 || box.height <= 1 || !element.checkVisibility()) return false;
                return (
                  box.left < -1 ||
                  box.right > innerWidth + 1 ||
                  (getComputedStyle(element).overflowX !== "visible" &&
                    element.clientWidth > 0 &&
                    element.scrollWidth > element.clientWidth + 1)
                );
              })
              .map((element) => element.outerHTML.slice(0, 120)),
          };
        }),
      )
      .toEqual({ extraWidth: 0, clipped: [] });
  }
  const { violations } = await new AxeBuilder({ page }).analyze();
  expect(violations.map((v) => [v.id, v.nodes.map((n) => [n.target, n.failureSummary])])).toEqual(
    [],
  );
  if (name && process.env.DOCS_CAPTURE === "1") {
    expect(process.env.SUMDOOR_TODAY).toBe("2026-10-31");
    const path = join(import.meta.dirname, "../../dashboard/e2e/screens", name + ".png");
    await page.screenshot({ path, animations: "disabled" });
    expect(statSync(path).size).toBeLessThanOrEqual(300000);
  }
}

for (const width of [1440, 390]) {
  for (const theme of ["light", "dark"] as const) {
    test(`@lane:c [control:S9-PAGE] developer reference at ${width} in ${theme}`, async ({
      page,
    }) => {
      test.setTimeout(90000);
      const errors = await watchErrors(page);
      const capture = (name: string) => checkPage(page, `${name}__${theme}__${width}`);
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
      await page.goto(origin + "/doors");
      await expect(page.locator("html")).toHaveClass(new RegExp(theme));
      await page.evaluate(() => document.fonts.ready);
      if (width === 390) {
        const current = page
          .locator("[data-toc-popover-trigger]")
          .getByText("OpenAPI specification");
        await expect(current).toHaveCSS("opacity", "1");
      }
      await capture("doors");
      await page
        .getByRole("link", { name: "developer reference", exact: true })
        .and(page.locator("#nd-page p a"))
        .click();
      await expect(page).toHaveURL(origin + "/developers");
      const scalar = page.frameLocator('iframe[title="Sumdoor REST reference"]');
      await expect(scalar.getByRole("heading", { name: "Sumdoor API" })).toBeVisible();
      await expect(scalar.locator("body")).toHaveClass(new RegExp(theme + "-mode"));
      const ids = await scalar
        .locator('[id^="v1/"][id*="."]')
        .evaluateAll((nodes) => nodes.map((node) => node.id).sort());
      expect(ids).toEqual(operations.map((op) => "v1/" + op.id).sort());
      await expect(page.getByRole("link", { name: "Live OpenAPI JSON" })).toHaveAttribute(
        "href",
        "https://api.sumdoor.com/openapi.json",
      );
      const rows = page.locator(".tool-list li");
      const rendered = await rows.evaluateAll((nodes) =>
        nodes
          .map((node) => [
            node.id,
            node.querySelector("code")?.textContent,
            node.querySelector("a:last-of-type[href^='/developers/rest']")?.textContent,
            node.querySelector("p:last-child")?.textContent,
          ])
          .sort(),
      );
      expect(rendered).toEqual(
        tools
          .map((tool) => [
            tool.name,
            tool.scope,
            operations.find((op) => op.id === tool.operationId)?.rest,
            `Read-only ${tool.annotations.readOnlyHint ? "yes" : "no"} · Confirmation ${tool.confirm ? "yes" : "no"} · Destructive ${tool.annotations.destructiveHint ? "yes" : "no"}`,
          ])
          .sort(),
      );
      await capture("developers");
      await page.locator('#nd-page a[href="#mcp-tools"]').first().click();
      const search = page.getByRole("searchbox", { name: "Search by name, Scope or REST path" });
      const status = page.locator(".tool-list").getByRole("status");
      await expect(search).toBeInViewport();
      await search.fill("reports.read");
      await expect(rows).toHaveCount(tools.filter((tool) => tool.scope === "reports.read").length);
      await search.fill("sankey");
      await expect(rows).toHaveCount(1);
      await expect(rows).toHaveId("reports_sankey");
      await expect(status).toHaveText(`Showing 1 tool out of ${tools.length}`);
      await search.blur();
      await capture("developers--state-tools");
      await search.fill("/v1/duplicates/merge");
      await expect(rows).toHaveId("duplicates_merge");
      await search.fill("developer.apiKeys.create");
      await expect(rows).toHaveCount(0);
      await expect(status).toHaveText(`Showing 0 tools out of ${tools.length}`);
      await search.clear();
      await expect(status).toHaveText(`Showing ${tools.length} tools out of ${tools.length}`);
      await page.goto(origin + "/developers#reports_sankey");
      await expect(page.locator("#reports_sankey")).toBeInViewport();
      await expect(page.locator("#reports_sankey a").last()).toHaveAttribute(
        "href",
        "/developers/rest#v1/reports.sankey",
      );
      await page.goto(origin + "/developers#duplicates_merge");
      const merge = page.locator("#duplicates_merge");
      await expect(merge).toBeInViewport();
      await merge.getByText("POST /v1/duplicates/merge").click();
      await expect(page).toHaveURL(origin + "/developers/rest#v1/duplicates.merge");
      const operation = page.locator('section[id="v1/duplicates.merge"]');
      const heading = operation.locator("h3");
      await expect(heading).toBeInViewport({ timeout: 10000 });
      await expect(heading).toHaveAttribute("aria-level", "2");
      await expect(operation).toContainText("Sumdoor-Confirm-Token");
      await capture("developers-rest");
      expect(errors).toEqual([]);
    });
  }
}

for (const theme of ["light", "dark"] as const) {
  for (const id of ["reports.sankey", "profile.get"]) {
    test(`@lane:c [control:S9-CONTRAST] Scalar renders ${id} in ${theme}`, async ({ page }) => {
      const errors = await watchErrors(page);
      await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(`${origin}/developers/rest#v1/${id}`);
      const operation = page.locator(`section[id="v1/${id}"]`);
      await expect(operation.locator("h3")).toBeInViewport({ timeout: 10000 });
      await expect(page.locator("body")).toHaveClass(new RegExp(theme + "-mode"));
      const highlight = id === "profile.get" ? ".hljs-literal" : ".hljs-number";
      await expect(operation.locator(highlight).first()).toBeVisible();
      await checkPage(page);
      expect(errors).toEqual([]);
    });
  }
}

test("@lane:c [control:S9-THEME] the embedded reference follows the docs theme", async ({
  page,
}) => {
  const errors = await watchErrors(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
  const toggle = page.getByRole("button", { name: "Toggle Theme", exact: true });
  const frame = page.frameLocator('iframe[title="Sumdoor REST reference"]');
  async function expectTheme(theme: "light" | "dark") {
    await expect(page.locator("html")).toHaveClass(new RegExp(theme));
    await expect(frame.getByRole("heading", { name: "Sumdoor API" })).toBeVisible();
    await expect(frame.locator("body")).toHaveClass(new RegExp(theme + "-mode"));
    await expect(frame.locator("body")).not.toHaveClass(
      theme === "dark" ? /light-mode/ : /dark-mode/,
    );
  }

  await page.goto(origin + "/developers");
  await expectTheme("light");
  await toggle.click();
  await expectTheme("dark");
  await checkPage(page);
  await toggle.click();
  await expectTheme("light");
  await checkPage(page);
  await toggle.click();
  await expectTheme("dark");
  await page.reload();
  await expectTheme("dark");
  await page.goto(origin + "/developers/rest");
  await expect(page.locator("body")).toHaveClass(/light-mode/);
  await page.emulateMedia({ colorScheme: "dark" });
  await expect(page.locator("body")).toHaveClass(/dark-mode/);
  expect(errors).toEqual([]);
});
