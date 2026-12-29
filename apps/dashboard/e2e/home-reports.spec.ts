import { execFileSync } from "node:child_process";
import { join } from "node:path";

import AxeBuilder from "@axe-core/playwright";
import { expect, type Page } from "@playwright/test";
import { z } from "zod";

import { lane, REPO_ROOT } from "./lane";
import { runPsql, signInWithLink, test } from "./sign-in";

const stack = lane();
const home = "sumdoor_home_layout";
const optOut = "sumdoor_display_prefs_opt_out";
const money = '[data-widget-id="money_flow"]';
const cards = "[data-home-card]";
const defaults = ["safe_to_spend", "upcoming_bills", "money_flow", "net_worth"];
const grid = (page: Page) =>
  page.locator(cards).evaluateAll((nodes) => nodes.map((n) => n.getAttribute("data-home-card")));
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const cookie = async (page: Page) =>
  (await page.context().cookies()).find((row) => row.name === home)?.value;
const setCookie = async (page: Page, name: string, value: string) =>
  page.context().addCookies([{ name, value, url: stack.dashboard.origin }]);

function seed(userId: string) {
  const owner = z.uuid().parse(userId);
  const space = z
    .uuid()
    .parse(runPsql(stack.dbUrl, `select id from public.spaces where owner_id='${owner}'`));
  const account = crypto.randomUUID();
  runPsql(
    stack.dbUrl,
    `
    begin;
    insert into public.accounts(id,space_id,name,kind,classification,currency,manual,history_complete_from,current_minor)
      values ('${account}','${space}','Everyday','checking','asset','GBP',true,'2026-08-01',258400);
    insert into public.transactions(space_id,account_id,booked_date,currency,amount_minor,base_currency,base_amount_minor,fx_rate,fx_rate_date,raw_description,flow_type,category_id,status)
      select '${space}','${account}',r.day::date,'GBP',r.amount,'GBP',r.amount,1,r.day::date,r.title,r.flow,c.id,'posted'
      from (values
        ('2026-09-01',280000,'Monthly income','income','salary'),
        ('2026-09-04',-98000,'Rent','essential_regular','rent'),
        ('2026-09-09',-32600,'Market','discretionary_irregular','groceries'),
        ('2026-10-04',-65000,'Rent','essential_regular','rent'),
        ('2026-10-06',174000,'Monthly income','income','salary')
      ) r(day,amount,title,flow,slug) join public.categories c on c.slug=r.slug and c.space_id is null;
    commit;`,
  );
  return space;
}

function readBack(userId: string) {
  const stdout = execFileSync(
    "bun",
    [
      "--no-env-file",
      "apps/api/src/__tests__/dashboard-readback.ts",
      JSON.stringify({ kind: "flow", userId, basis: "accrual" }),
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
  return z
    .object({
      nodes: z.array(z.object({ column: z.string(), id: z.string(), amountMinor: z.int() })),
    })
    .parse(JSON.parse(stdout))
    .nodes.filter((node) => node.column === "source" || node.column === "band");
}

function errorsOn(page: Page) {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (msg) => {
    if (msg.type() === "error" || /hydrat/i.test(msg.text())) errors.push(msg.text());
  });
  return errors;
}

async function accessible(page: Page) {
  const { violations } = await new AxeBuilder({ page }).analyze();
  expect(violations.map((v) => [v.id, v.nodes.map((n) => n.target)])).toEqual([]);
}

async function capture(page: Page, mode: string, theme: string, width: number) {
  await page.setViewportSize({
    width,
    height: await page.evaluate(() => document.documentElement.scrollHeight),
  });
  await page.evaluate(() => window.scrollTo(0, 0));
  await accessible(page);
  const path = join(import.meta.dirname, "screens", mode + "__" + theme + "__" + width + ".png");
  const png = await page.screenshot({
    ...(process.env.SUMDOOR_CAPTURE_SCREENS === "1" ? { path } : {}),
    animations: "disabled",
    fullPage: true,
  });
  expect(png.length).toBeGreaterThan(10000);
  expect(png.length).toBeLessThanOrEqual(300000);
}

function expectServerChart(html: string, id: string) {
  expect(html).toContain(`data-widget-id="${id}" style="height:280px"`);
  const figure = html.match(new RegExp(`<figure data-report-id="${id}".*?</figure>`, "s"))?.[0];
  expect(figure).toContain('data-slot="skeleton"');
  expect(figure).toContain('data-slot="data-table-twin"');
  expect(figure).not.toContain("<svg");
  expect(figure).not.toContain('data-slot="band-bar"');
  expect(figure).not.toContain('data-slot="report-bar"');
}

async function firstPaint(page: Page, ids: string[], spans: number[]) {
  const response = await page.goto("/");
  const html = (await response?.text()) ?? "";
  const rows = [...html.matchAll(/data-home-card="([^"]+)" data-span="(\d+)"/g)];
  expect(rows.map(([, id]) => id)).toEqual(ids);
  expect(rows.map(([, , span]) => Number(span))).toEqual(spans);
  await expect(page.locator('[data-slot="realtime-bridge"]').first()).toHaveAttribute(
    "data-realtime-status",
    "subscribed",
    { timeout: 15000 },
  );
  expect(await grid(page)).toEqual(ids);
  expect(
    await page
      .locator(cards)
      .evaluateAll((nodes) => nodes.map((n) => Number(n.getAttribute("data-span")))),
  ).toEqual(spans);
  return html;
}

test.describe("Home reports", { tag: "@lane:a" }, () => {
  test.describe.configure({ timeout: 120000 });
  test("[control:HOME-CHART] the mini chart, bar and twin show the same projection in both themes", async ({
    page,
    mintedUser,
  }) => {
    seed(mintedUser.id);
    const errors = errorsOn(page);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await signInWithLink(stack, page, mintedUser.email);
    const nodes = readBack(mintedUser.id);
    expect(nodes).toHaveLength(4);
    const chart = page.locator(money);
    const mini = chart.locator('svg[data-slot="mini-flow"]');
    const bar = chart.locator('[data-slot="band-bar"]');
    for (const theme of ["light", "dark"]) {
      await page.evaluate((value) => localStorage.setItem("theme", value), theme);
      const html = await firstPaint(page, defaults, [4, 8, 8, 4]);
      expectServerChart(html, "money_flow");
      await expect(
        page.locator('[data-widget-id="net_worth"] [data-slot="net-worth-widget"]'),
      ).toContainText("£2,584.00");
      await expect(mini).toHaveCount(1);
      await expect(page.locator("html")).toHaveClass(new RegExp(theme));
      await expect(chart).toHaveCSS("height", "280px");
      await expect(chart).toContainText("1 Sept 2026 – 30 Sept 2026");
      await page.evaluate(() => document.fonts.ready);
      for (const width of [1440, 390]) {
        await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
        await expect(width === 390 ? bar : mini).toBeVisible();
        await expect(width === 390 ? mini : bar).toBeHidden();
        if (width === 390) await expect(bar).toHaveCSS("gap", "2px");
        const shown = nodes.filter((row) => width === 1440 || row.column === "band");
        const marks = (width === 390 ? bar : mini).locator("[data-node]");
        expect(
          await marks.evaluateAll((elements) =>
            elements.map((mark) => [
              mark.getAttribute("data-node"),
              Number(mark.getAttribute("data-minor")),
            ]),
          ),
        ).toEqual(shown.map((node) => [node.id, node.amountMinor]));
        await chart.locator("summary").click();
        const values = chart.locator("tbody tr");
        await expect(values).toHaveCount(nodes.length);
        for (const [index, node] of nodes.entries())
          await expect(values.nth(index)).toContainText(
            new Intl.NumberFormat("en-GB", { style: "currency", currency: "GBP" }).format(
              node.amountMinor / 100,
            ),
          );
        await chart.locator("summary").click();
        for (const mode of ["home", "home--state-customise"]) {
          if (mode !== "home") await button(page, "Customise").click();
          await capture(page, mode, theme, width);
          if (mode !== "home") await button(page, "Done").click();
        }
      }
    }
    expect(errors).toEqual([]);
  });

  test("[control:HOME-CHART] the other User sees their own reports in the default layout", async ({
    page,
  }) => {
    const errors = errorsOn(page);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await signInWithLink(stack, page, "other@sumdoor.localhost");
    for (const theme of ["light", "dark"]) {
      await page.evaluate((value) => localStorage.setItem("theme", value), theme);
      await firstPaint(page, defaults, [4, 8, 8, 4]);
      await expect(page.locator("html")).toHaveClass(new RegExp(theme));
      await expect(button(page, "Customise")).toBeVisible();
      await expect(page.locator(money).locator("[data-state]")).toBeVisible();
      await expect(page.locator(money)).not.toContainText("Lands in B15");
      await expect(
        page.locator('[data-widget-id="net_worth"] [data-slot="net-worth-widget"]'),
      ).toBeVisible();
      await page.evaluate(() => document.fonts.ready);
      for (const width of [1440, 390]) {
        await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
        await capture(page, "home--as-other", theme, width);
      }
    }
    expect(errors).toEqual([]);
  });

  for (const method of ["keyboard", "pointer"] as const) {
    test(`[control:HOME-EDIT] ${method} can arrange, hide, restore, add and reset cards`, async ({
      page,
      mintedUser,
    }) => {
      const errors = errorsOn(page);
      seed(mintedUser.id);
      const mobile = method === "keyboard";
      await page.setViewportSize(
        mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 },
      );
      await signInWithLink(stack, page, mintedUser.email);
      async function activate(name: string) {
        const target = button(page, name);
        if (method === "keyboard") await target.press("Enter");
        else await target.click();
      }
      await activate("Customise");
      await activate("Move down Safe to spend");
      expect(await grid(page)).toEqual([
        "upcoming_bills",
        "safe_to_spend",
        "money_flow",
        "net_worth",
      ]);
      await activate("Move up Safe to spend");
      expect(await grid(page)).toEqual(defaults);
      await activate("Hide Upcoming bills");
      await expect(page.locator('[data-widget-id="upcoming_bills"]')).toHaveCount(0);
      await activate("Show Upcoming bills");
      await activate("Add Cash flow");
      await activate("Add Spending by category");
      await activate("Add Month on month");
      await expect(
        page.locator('[data-slot="home-report"] [data-slot="data-table-twin"]'),
      ).toHaveCount(4);
      const handle = button(page, "Drag Safe to spend");
      await handle.scrollIntoViewIfNeeded();
      if (method === "keyboard") {
        await handle.press("Space");
        await expect(handle).toHaveAttribute("aria-pressed", "true");
        await page.keyboard.press("ArrowDown");
        await expect(page.getByText("Over Upcoming bills.", { exact: true })).toHaveCount(1);
        await page.keyboard.press("Space");
      } else {
        const a = await handle.boundingBox();
        const b = await page.locator('[data-widget-id="upcoming_bills"]').boundingBox();
        if (!a || !b) throw new Error("Expected drag targets");
        await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
        await page.mouse.down();
        await page.mouse.move(a.x + a.width / 2 + 9, a.y + a.height / 2);
        await page.mouse.move(b.x + b.width / 2, b.y + 15, { steps: 15 });
        await page.mouse.up();
      }
      const ids = [
        "upcoming_bills",
        "safe_to_spend",
        "money_flow",
        "net_worth",
        "cash_flow",
        "spending_by_category",
        "month_on_month",
      ];
      await expect.poll(() => grid(page)).toEqual(ids);
      if (mobile) await page.setViewportSize({ width: 1440, height: 900 });
      const flowCard = page.locator('[data-home-card="money_flow"]');
      await expect(async () => {
        if ((await flowCard.getAttribute("data-span")) === "8")
          await activate("Change width of Money flow, currently 8 columns");
        await expect(flowCard).toHaveAttribute("data-span", "12", { timeout: 500 });
      }).toPass({ timeout: 5000 });
      if (mobile) await page.setViewportSize({ width: 390, height: 844 });
      await activate("Done");
      const html = await firstPaint(page, ids, [8, 4, 12, 4, 4, 4, 4]);
      for (const id of ["money_flow", "cash_flow", "spending_by_category", "month_on_month"]) {
        expectServerChart(html, id);
        const card = page.locator('[data-widget-id="' + id + '"]');
        await expect(card.locator('[data-slot="data-table-twin"]')).toHaveCount(1);
        await expect(card.locator('[data-slot="skeleton"]')).toHaveCount(0);
        const marks =
          id === "money_flow" ? 'svg[data-slot="mini-flow"]' : '[data-slot="report-bar"]';
        await expect(card.locator(marks).first()).toBeAttached();
      }
      await expect(page.locator('[data-widget-id="spending_by_category"]')).toContainText(
        "Groceries",
      );
      await expect(page.locator('[data-widget-id="cash_flow"]')).toContainText("£1,494.00");
      const comparison = page.locator('[data-widget-id="month_on_month"]');
      const changeMonth = comparison.getByRole("button", { name: "This month" });
      if (method === "keyboard") await changeMonth.press("Enter");
      else await changeMonth.click();
      await expect(comparison).toContainText("£650.00");
      await expect(comparison).toContainText("£1,306.00");
      await accessible(page);
      await activate("Customise");
      await activate("Reset layout");
      await activate("Done");
      expect(await cookie(page)).toBeUndefined();
      await firstPaint(page, defaults, [4, 8, 8, 4]);
      expect(errors).toEqual([]);
    });
  }

  test("[control:HOME-COOKIE] first HTML ignores opted-out preferences, and two Users share only card settings", async ({
    page,
    mintedUser,
    browser,
  }) => {
    const errors = errorsOn(page);
    seed(mintedUser.id);
    await signInWithLink(stack, page, mintedUser.email);
    const chart = page.locator(money);
    await chart.getByRole("button", { name: "This month" }).click();
    await expect(chart).toContainText("£1,740.00");
    await button(page, "Customise").click();
    await button(page, "Move up Money flow").click();
    await button(page, "Change width of Money flow, currently 8 columns").click();
    await button(page, "Hide Net worth").click();
    const saved = z.string().parse(await cookie(page));
    expect(JSON.parse(decodeURIComponent(saved))).toEqual({
      v: 1,
      items: [
        { id: "safe_to_spend", span: 4, hidden: false },
        { id: "money_flow", span: 12, hidden: false, period: "this_month" },
        { id: "upcoming_bills", span: 8, hidden: false },
        { id: "net_worth", span: 4, hidden: true },
      ],
    });
    const order = ["safe_to_spend", "money_flow", "upcoming_bills"];
    await firstPaint(page, order, [4, 12, 8]);
    await expect(chart).toContainText("1 Oct 2026 – 31 Oct 2026");
    const other = await browser.newPage({ baseURL: stack.dashboard.origin });
    const otherErrors = errorsOn(other);
    try {
      await setCookie(other, home, saved);
      await signInWithLink(stack, other, "other@sumdoor.localhost");
      const html = await firstPaint(other, order, [4, 12, 8]);
      await expect(other.locator(money)).toContainText("€39.90");
      expect(html).not.toContain("£1,740.00");
      expect(html).not.toContain(mintedUser.email);
      expect(await cookie(other)).toBe(saved);
      expect(otherErrors).toEqual([]);
    } finally {
      await other.close();
    }
    await setCookie(page, optOut, "1");
    const html = await firstPaint(page, defaults, [4, 8, 8, 4]);
    expect(html).not.toContain("£1,740.00");
    await expect(chart).toContainText("£2,800.00");
    await expect.poll(() => cookie(page)).toBeUndefined();
    await chart.getByRole("button", { name: "This month" }).click();
    await expect(chart).toContainText("£1,740.00");
    expect(await cookie(page)).toBeUndefined();
    await page.context().clearCookies({ name: optOut });
    await firstPaint(page, defaults, [4, 8, 8, 4]);
    expect(await cookie(page)).toBeUndefined();
    await expect(chart).toContainText("£2,800.00");
    await chart.getByRole("button", { name: "This month" }).click();
    expect(await cookie(page)).toBeDefined();
    expect(errors).toEqual([]);
  });

  test("[control:HOME-COVERAGE] partial history and an unavailable previous month retain their coverage", async ({
    page,
    mintedUser,
  }) => {
    const space = seed(mintedUser.id);
    const errors = errorsOn(page);
    runPsql(
      stack.dbUrl,
      `begin;
      update public.transactions set base_currency=null,base_amount_minor=null,fx_rate=null,fx_rate_date=null where space_id='${space}' and booked_date<'2026-10-01';
      insert into public.accounts(space_id,name,kind,classification,currency,manual,history_complete_from) values ('${space}','Recent','checking','asset','GBP',true,'2026-10-04');
      commit;`,
    );
    await signInWithLink(stack, page, mintedUser.email);
    const chart = page.locator(money);
    await expect(chart).toContainText("Not available");
    await expect(chart).not.toContainText("£0");
    await chart.getByRole("button", { name: "This month" }).click();
    await expect(chart).toContainText("History before 4 Oct 2026 is incomplete.");
    await expect(chart).toContainText("£650.00");
    await button(page, "Customise").click();
    await button(page, "Add Month on month").click();
    const comparison = page.locator('[data-widget-id="month_on_month"]');
    await comparison.getByRole("button", { name: "This month" }).click();
    await expect(comparison).toContainText("Partial");
    await expect(comparison).toContainText("Not available");
    await expect(comparison).toContainText("No comparison available");
    await expect(comparison).not.toContainText("£0");
    await accessible(page);
    expect(errors).toEqual([]);
  });

  test("[control:HOME-LIVE] a private rebuild refreshes Home and Flow without navigation", async ({
    page,
    mintedUser,
  }) => {
    const space = seed(mintedUser.id);
    const errors = errorsOn(page);
    await signInWithLink(stack, page, mintedUser.email);
    const flow = await page.context().newPage();
    const flowErrors = errorsOn(flow);
    await flow.goto("/flow");
    const origins = [];
    for (const tab of [page, flow]) {
      await expect(tab.locator('[data-slot="realtime-bridge"]').first()).toHaveAttribute(
        "data-realtime-status",
        "subscribed",
        { timeout: 15000 },
      );
      origins.push(await tab.evaluate(() => performance.timeOrigin));
    }
    const figures = [page.locator(money), flow.locator('[data-slot="flow"] dd').first()];
    for (const figure of figures) await expect(figure).toContainText("£2,800.00");
    const event = crypto.randomUUID();
    runPsql(
      stack.dbUrl,
      `begin;
      update public.transactions set amount_minor=283000,base_amount_minor=283000 where space_id='${space}' and booked_date='2026-09-01';
      insert into public.activities(id,space_id,type,band,priority,actor_kind,dedup_key,correlation_id)
      values ('${event}','${space}','rollup_rebuilt','audit',4,'system','${event}','${event}');
      commit;`,
    );
    for (const figure of figures)
      await expect(figure).toContainText("£2,830.00", { timeout: 30000 });
    expect(
      await Promise.all([page, flow].map((tab) => tab.evaluate(() => performance.timeOrigin))),
    ).toEqual(origins);
    expect([...errors, ...flowErrors]).toEqual([]);
  });
});
