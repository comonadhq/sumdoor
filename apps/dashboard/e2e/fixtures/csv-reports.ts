import { execFileSync } from "node:child_process";
import { join } from "node:path";

import AxeBuilder from "@axe-core/playwright";
import { expect, type Locator, type Page } from "@playwright/test";
import { assertAllocation, type Rows } from "@sumdoor/e2e/sankey";
import { SOURCE_LOCALE } from "@sumdoor/i18n/locales";
import { z } from "zod";

import { lane, REPO_ROOT } from "../lane";

const stack = lane();
const graph = z.object({
  nodes: z.array(z.object({ id: z.string(), column: z.string(), amountMinor: z.int().positive() })),
  links: z.array(
    z.object({
      source: z.string(),
      target: z.string(),
      amountMinor: z.int().positive(),
      drill: z.string(),
    }),
  ),
});
type Graph = z.infer<typeof graph>;
const root = '[data-slot="flow"]';
const totals = ["€42.00", "€21.85", "€42.00", "€42.00"];

function readBack(userId: string, basis: string) {
  const output = execFileSync(
    "bun",
    [
      "--no-env-file",
      "apps/api/src/__tests__/dashboard-readback.ts",
      JSON.stringify({ kind: "csv", userId, basis }),
    ],
    {
      cwd: REPO_ROOT,
      encoding: "utf8",
      env: {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        DATABASE_URL: stack.dbUrl,
        PORT: stack.api.port,
        NODE_ENV: "test",
        SUMDOOR_TODAY: "2026-10-31",
      },
    },
  );
  const reads = z.record(z.string(), z.unknown()).parse(JSON.parse(output));
  const summaries = {
    sankey: {
      incomeMinor: 4200,
      spendMinor: 2185,
      keptInAccountsMinor: 2015,
      sourcesMinor: 4200,
      sinksMinor: 4200,
    },
    ["cashFlow"]: { incomeMinor: 4200, netMinor: 2015 },
    spendingByCategory: { spendMinor: 2185 },
    fixedVsVariable: { fixedMinor: 0, variableMinor: 2185, feesAndInterestMinor: 0 },
    savingsRate: { numeratorMinor: 2015, denominatorMinor: 4200 },
    feesAndInterest: { feesAndInterestMinor: 0, impliedFxCostMinor: 0 },
  };
  for (const [name, summary] of Object.entries(summaries)) {
    const expected = {
      state: "partial",
      reason: "history_shallow",
      data: {
        basis,
        period: { from: "2026-10-01", to: "2026-10-31" },
        baseCurrency: { code: "EUR", exponent: 2 },
        coverage: { status: "partial", countedRows: 3, completeFrom: "2026-10-05" },
        summary,
      },
    };
    expect(reads[name]).toMatchObject(
      name === "cashFlow" || name === "spendingByCategory" ? { current: expected } : expected,
    );
  }
  return z.object({ data: graph }).parse(reads.sankey).data;
}

async function twin(chart: Locator, values: { amountMinor: number }[]) {
  await chart.locator("summary").click();
  const rows = chart.locator('[data-slot="data-table-twin"] tbody tr');
  await expect(rows).toHaveCount(values.length);
  const euro = new Intl.NumberFormat(SOURCE_LOCALE, { style: "currency", currency: "EUR" });
  await expect(rows).toContainText(values.map(({ amountMinor }) => euro.format(amountMinor / 100)));
  await chart.locator("summary").click();
}

async function capture(page: Page, route: string, check: (width: number) => Promise<void>) {
  const reports = route.startsWith("home") ? page.locator('[data-slot="home-report"]') : null;
  for (const theme of ["light", "dark"]) {
    await page.evaluate((theme) => localStorage.setItem("theme", theme), theme);
    await page.reload();
    await expect(page.locator("html")).toHaveClass(new RegExp(theme));
    await page.evaluate(() => document.fonts.ready);
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      await check(width);
      await page.mouse.move(width - 1, 1);
      if (reports) {
        await reports.evaluateAll((widgets) => {
          for (const widget of widgets) widget.scrollTop = 0;
        });
        const height = await page.evaluate(() =>
          Math.max(window.innerHeight, document.documentElement.scrollHeight),
        );
        await page.setViewportSize({ width, height });
      }
      await page.evaluate(() => window.scrollTo(0, 0));
      const { violations } = await new AxeBuilder({ page }).analyze();
      expect(violations.map((v) => [v.id, v.nodes.map((n) => n.target)])).toEqual([]);
      const path = join(
        import.meta.dirname,
        "../screens",
        route + "--state-csv__" + theme + "__" + width + ".png",
      );
      if (reports) {
        for (const report of await reports.all()) {
          await expect(report).toHaveJSProperty("scrollTop", 0);
        }
        if (width === 390) {
          const { height, scrollHeight } = await page.evaluate(() => ({
            height: window.innerHeight,
            scrollHeight: document.documentElement.scrollHeight,
          }));
          expect(height).toBeGreaterThanOrEqual(scrollHeight);
        }
        for (const name of ["Last month", "This month", "All money flow"]) {
          await expect(reports.getByText(name, { exact: true })).toBeInViewport({ ratio: 1 });
        }
      }
      const png = await page.screenshot({
        ...(process.env.SUMDOOR_CAPTURE_SCREENS === "1" ? { path } : {}),
        animations: "disabled",
        fullPage: true,
      });
      expect(png.length).toBeLessThanOrEqual(300000);
    }
  }
  await page.setViewportSize({ width: 1440, height: 900 });
}

async function home(page: Page, report: Graph) {
  await page.goto("/");
  const widget = page.locator('[data-widget-id="money_flow"]');
  await widget.getByRole("button", { name: "This month" }).click();
  await expect(widget).toContainText("1 Oct 2026");
  const nodes = report.nodes.filter((node) => node.column === "source" || node.column === "band");
  await capture(page, "home", async (width) => {
    await expect(widget).toContainText("1 Oct 2026 – 31 Oct 2026");
    const chart = widget.locator(
      width === 390 ? '[data-slot="band-bar"]' : '[data-slot="mini-flow"]',
    );
    await expect(chart).toBeVisible();
    const displayed = nodes.filter((node) => width === 1440 || node.column === "band");
    expect(
      await chart
        .locator("[data-node]")
        .evaluateAll((marks) =>
          marks.map((mark) => [
            mark.getAttribute("data-node"),
            Number(mark.getAttribute("data-minor")),
          ]),
        ),
    ).toEqual(displayed.map((node) => [node.id, node.amountMinor]));
    await twin(widget, nodes);
  });
}

export async function reports(page: Page, userId: string, rows: Rows) {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/flow?period=month&from=2026-10-01");
  const flow = page.locator(root);
  let sheetUrl = "";
  for (const basis of ["cash", "accrual"]) {
    const report = readBack(userId, basis);
    assertAllocation(report);
    await flow.getByRole("button", { name: basis, exact: false }).click();
    await expect(flow.locator('[data-slot="chart-shell"]')).toHaveAccessibleName(
      new RegExp(basis, "i"),
    );
    await expect(flow.locator("dd")).toHaveText(totals);
    await expect(flow).toContainText("History before 5 Oct 2026 is incomplete.");
    const edge = report.links.find((link) => link.source === "band:discretionary_irregular");
    if (!edge) throw new Error("Missing spending link");
    const link = flow.locator(`[data-flow-kind="link"][href*="id=${edge.drill}"]`);
    await link.focus();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/sheet=flow/);
    sheetUrl = page.url();
    const drill = page.locator("[data-transaction]");
    await expect(drill).toHaveCount(2);
    expect(
      await drill.evaluateAll((els) => els.map((el) => el.getAttribute("data-transaction")).sort()),
    ).toEqual(
      rows
        .filter((row) => row.amount < 0)
        .map((row) => row.id)
        .sort(),
    );
    await page.keyboard.press("Escape");
    await expect(link).toBeFocused();
    await expect(flow.locator("dd")).toHaveText(totals);
    const after = readBack(userId, basis);
    assertAllocation(after);
    expect(after).toEqual(report);
    await page.keyboard.press("m");
    await expect(flow.locator("dd").first()).toHaveText("Hidden amount");
    await expect(page).toHaveURL(/mask=true/);
    await expect(flow).not.toContainText("€");
    await page.keyboard.press("m");
    await expect(flow.locator("dd")).toHaveText(totals);
    await expect(page).not.toHaveURL(/mask=true/);
    if (basis === "accrual") {
      await capture(page, "flow", async () => {
        await expect(flow.locator("dd")).toHaveText(totals);
        await expect(flow.locator('[data-flow-kind="node"]').first()).toBeVisible();
        await twin(flow, [...report.nodes, ...report.links]);
      });
      await home(page, report);
    }
  }
  return sheetUrl;
}

export async function otherReports(page: Page) {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/flow?period=month&from=2026-10-01");
  await capture(page, "flow--as-other", async () => {
    await expect(page.locator(root)).toContainText("No money moved in this period.");
    await expect(page.locator(root)).not.toContainText("€42.00");
  });
  await page.goto("/");
  const widget = page.locator('[data-widget-id="money_flow"]');
  await widget.getByRole("button", { name: "This month" }).click();
  await expect(widget).toContainText("1 Oct 2026");
  await capture(page, "home--as-other", async () => {
    await expect(widget).toContainText("1 Oct 2026");
    await expect(widget.locator("[data-state]")).toBeVisible();
    await expect(widget).not.toContainText("€42.00");
  });
}
