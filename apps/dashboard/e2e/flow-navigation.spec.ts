import { execFileSync } from "node:child_process";
import { join } from "node:path";

import AxeBuilder from "@axe-core/playwright";
import { expect, type Page } from "@playwright/test";
import { encryptOverrides } from "flags";
import { z } from "zod";

import { lane, REPO_ROOT } from "./lane";
import { runPsql, signInWithLink, test } from "./sign-in";

const stack = lane();
const flow = '[data-slot="flow"]';
const groceries = "role=link[name=/^Flexible to Groceries/]";
const period = "period=month&from=2026-09-01";
const route = "/flow?" + period;
const key = (slug: string) =>
  z
    .guid()
    .parse(
      runPsql(
        stack.dbUrl,
        `select id from public.categories where slug='${slug}' and space_id is null`,
      ),
    );

function fixture(userId: string) {
  const market = key("groceries");
  const rent = key("rent");
  const salary = key("salary");
  const owner = z.uuid().parse(userId);
  const ids = Array.from({ length: 6 }, () => crypto.randomUUID());
  const [income, purchase, refund, split, home, prior] = ids;
  runPsql(
    stack.dbUrl,
    `
  begin;
  insert into public.accounts (space_id,name,kind,classification,currency,manual,history_complete_from)
    select id,'Everyday','checking','asset','GBP',true,'2026-08-01' from public.spaces where owner_id='${owner}';
  insert into public.transactions (id,space_id,account_id,booked_date,currency,amount_minor,base_currency,base_amount_minor,fx_rate,fx_rate_date,
     raw_description,flow_type,category_id,kind,status,merchant_source,merchant_id)
    select r.id::uuid,a.space_id,a.id,r.day::date,'GBP',r.amount,'GBP',r.amount,1,r.day::date,
       r.title,r.flow,r.category::uuid,r.kind,'posted',case when r.merchant then 'user' end,case when r.merchant then (select id from public.merchants where status='approved' order by id fetch first row only) end
    from public.accounts a join public.spaces s on s.id=a.space_id cross join (values
       ('${income}','2026-09-01',280000,'Monthly income','income','${salary}','standard',false),
       ('${purchase}','2026-08-25',-6000,'August market','discretionary_irregular','${market}','standard',true),
       ('${refund}','2026-09-02',2000,'Market refund','refund',null,'refund',true),
       ('${split}','2026-09-08',-36000,'Local market','discretionary_irregular',null,'standard',true),
       ('${home}','2026-09-03',-98000,'Rent','essential_regular','${rent}','standard',false),
       ('${prior}','2026-08-01',275000,'August income','income','${salary}','standard',false)
    ) r(id,day,amount,title,flow,category,kind,merchant) where s.owner_id='${owner}';
  insert into public.transaction_splits(space_id,transaction_id,category_id,amount_minor,currency,flow_type)
    select space_id,id,'${market}'::uuid,-30000,'GBP','discretionary_irregular' from public.transactions where id='${split}'
    union all select space_id,id,'${rent}'::uuid,-6000,'GBP','essential_regular' from public.transactions where id='${split}';
  commit;`,
  );
  return { market, rent, behind: [split, refund, purchase], income };
}

function readBack(userId: string, basis: string) {
  const output = execFileSync(
    "bun",
    [
      "--no-env-file",
      "apps/api/src/__tests__/dashboard-readback.ts",
      JSON.stringify({ kind: "flow", userId, basis }),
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
      summary: z.object({
        incomeMinor: z.int(),
        spendMinor: z.int(),
        sourcesMinor: z.int(),
        sinksMinor: z.int(),
      }),
      basis: z.string(),
      period: z.object({ from: z.string(), to: z.string() }),
      baseCurrency: z.object({ code: z.string() }),
      coverage: z.object({ status: z.string() }),
      links: z.array(
        z.object({
          drill: z.string(),
          target: z.string(),
          source: z.string(),
          amountMinor: z.int(),
        }),
      ),
    })
    .parse(JSON.parse(output));
}
function errorsOn(page: Page) {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (/hydrat|react error #41[89]/i.test(message.text())) errors.push(message.text());
  });
  return errors;
}
async function accessible(page: Page) {
  const { violations } = await new AxeBuilder({ page }).analyze();
  expect(violations.map((v) => [v.id, v.nodes.map((n) => n.target)])).toEqual([]);
}
async function capture(page: Page, prefix: string, ready: string) {
  await page.emulateMedia({ reducedMotion: "reduce" });
  for (const theme of ["light", "dark"]) {
    await page.evaluate((value) => localStorage.setItem("theme", value), theme);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload();
    await expect(page.locator("html")).toHaveClass(new RegExp(theme));
    await expect(page.locator(ready).first()).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    for (const width of [390, 1440]) {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      await accessible(page);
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
test.describe("Flow navigation", { tag: "@lane:a" }, () => {
  test.describe.configure({ timeout: 120000 });
  for (const custom of [undefined, true, false]) {
    test(`[control:S4-FLOW] ${custom ?? "default"} renders both bases from all four Doors`, async ({
      page,
      mintedUser,
    }) => {
      const { behind, market, rent } = fixture(mintedUser.id);
      const errors = errorsOn(page);
      await page.emulateMedia({ reducedMotion: "reduce" });
      if (custom !== undefined) {
        const secret = z.string().min(1).parse(process.env.FLAGS_SECRET);
        await page.context().addCookies([
          {
            name: "vercel-flag-overrides",
            value: await encryptOverrides({ custom_sankey: custom }, secret),
            url: stack.dashboard.origin,
          },
        ]);
      }
      await signInWithLink(stack, page, mintedUser.email);
      await page.goto("/flow");
      const root = page.locator(flow);
      await expect(root.getByText("1 Sept 2026 – 30 Sept 2026")).toBeVisible();
      for (const basis of ["accrual", "cash"]) {
        const report = readBack(mintedUser.id, basis);
        expect(report).toMatchObject({
          period: { from: "2026-09-01", to: "2026-09-30" },
          basis,
          coverage: { status: "complete" },
          baseCurrency: { code: "GBP" },
          summary: {
            incomeMinor: 280000,
            spendMinor: 132000,
            sourcesMinor: 280000,
            sinksMinor: 280000,
          },
        });
        await root.getByRole("button", { name: basis, exact: false }).click();
        await expect(page).toHaveURL(new RegExp("basis=" + basis));
        await expect(root.locator('[data-slot="chart-shell"]')).toHaveAccessibleName(
          new RegExp(basis, "i"),
        );
        await expect(root.locator("[data-renderer]")).toHaveAttribute(
          "data-renderer",
          custom === false ? "recharts" : "visx",
        );
        await expect(root.locator(".recharts-wrapper")).toHaveCount(custom === false ? 1 : 0);
        await expect(root.locator("dd")).toHaveText([
          "£2,800.00",
          "£1,320.00",
          "£2,800.00",
          "£2,800.00",
        ]);
        const link = root.locator(groceries);
        const edge = report.links.find((row) => row.target.endsWith(market));
        expect(edge?.amountMinor).toBe(28000);
        await expect(link).toHaveAccessibleName(/Flexible to Groceries.*£280.00.*10%/);
        await expect(link).toHaveAttribute("href", new RegExp("id=" + edge?.drill));
        await link.focus();
        await page.keyboard.press("Enter");
        const rows = page.locator("[data-transaction]");
        await expect(rows).toHaveCount(3);
        expect(
          await rows.evaluateAll((els) => els.map((el) => el.getAttribute("data-transaction"))),
        ).toEqual(behind);
        await expect(page).toHaveURL(/sheet=flow/);
        const sheetUrl = page.url();
        await page.keyboard.press("m");
        await page.keyboard.press("[");
        expect(page.url()).toBe(sheetUrl);
        await page.goBack();
        await expect(link).toBeFocused();
        const opener = page.url();
        await page.goForward();
        await expect(rows).toHaveCount(3);
        await page.reload();
        await expect(rows).toHaveCount(3);
        const origin = await page.evaluate(() => performance.timeOrigin);
        await page.keyboard.press("Escape");
        await expect(page).toHaveURL(opener);
        await expect(link).toBeFocused();
        expect(await page.evaluate(() => performance.timeOrigin)).toBe(origin);
        await accessible(page);
      }
      if (custom === undefined) {
        await page.goto(route);
        await capture(page, "flow", groceries);
        await page.locator(groceries).focus();
        await page.keyboard.press("Enter");
        await expect(page.locator("[data-transaction]")).toHaveCount(3);
        await expect(page).toHaveURL(/sheet=flow/);
        await capture(page, "flow--state-drill", "[data-transaction]");
        await page.getByRole("link", { name: "View category" }).click();
        const chip = '[data-filter-chip="category"]';
        await expect(page.locator(chip)).toContainText("Groceries");
        await capture(page, "transactions--state-category", chip);
        await page.goto(`/transactions?category=${market},${rent}`);
        await expect(page.locator(chip)).toHaveCount(2);
        await page.locator(chip).first().getByRole("button").click();
        await expect(page.locator(chip)).toHaveCount(1);
        await expect(page).toHaveURL(new RegExp("category=" + rent + "$"));
        await page.goBack();
        await expect(page.locator(chip)).toHaveCount(2);
        await page.goForward();
        await expect(page.locator(chip)).toHaveCount(1);
        await page.getByRole("button", { name: "Clear all", exact: true }).click();
        await expect(page.locator('[data-slot="active-filter-chips"]')).toHaveCount(0);
      }
      expect(errors).toEqual([]);
    });
  }
});

test.describe("Report states", { tag: "@lane:a" }, () => {
  test.describe.configure({ timeout: 90000 });
  test("[control:S4-KEYS] period, node, sheet and display shortcuts preserve focus", async ({
    page,
    mintedUser,
  }) => {
    const errors = errorsOn(page);
    fixture(mintedUser.id);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await signInWithLink(stack, page, mintedUser.email);
    await page.goto("/flow");
    const root = page.locator(flow);
    const nodes = root.locator('[data-flow-kind="node"]');
    await expect(nodes.first()).toBeVisible();
    const kept = root.locator('[data-flow-kind="link"][data-flow-id*="band:kept_in_accounts"]');
    await kept.focus();
    await expect(root.locator('[data-slot="sankey-tooltip"]')).toContainText("Money that stayed");
    await page.keyboard.press("Enter");
    await expect(page.getByRole("dialog")).toContainText("£2,800.00 − £1,320.00 = £1,480.00");
    await expect(page).toHaveURL(/sheet=flow/);
    await page.keyboard.press("Escape");
    await expect(kept).toBeFocused();
    await page.goto("/flow");
    await expect(nodes.first()).toBeVisible();
    await root.getByRole("button", { name: "Next period" }).focus();
    await page.keyboard.press("Tab");
    await expect(nodes.first()).toBeFocused();
    await page.keyboard.press("ArrowRight");
    await expect(nodes.nth(1)).toBeFocused();
    await page.keyboard.press("Enter");
    const selected = root.locator('[data-flow-id="band:essential_regular"]');
    await expect(page).toHaveURL(/node=band/);
    await expect(selected).toBeFocused();
    await page.reload();
    await expect(selected).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(page).not.toHaveURL(/node=/);
    await page.goBack();
    await expect(selected).toBeFocused();
    await page.goForward();
    await expect(page).not.toHaveURL(/node=/);
    await page.keyboard.press("m");
    await expect(root.locator("dd").first()).toHaveText("Hidden amount");
    await expect(root).not.toContainText("£");
    await page.keyboard.press("m");
    await expect(root.locator("dd").first()).toHaveText("£2,800.00");
    await page.keyboard.press("[");
    await expect(root.locator("dd").first()).toHaveText("£2,750.00");
    await page.keyboard.press("]");
    await expect(root.locator("dd").first()).toHaveText("£2,800.00");
    await page.keyboard.press("]");
    await expect(root.getByText("No money moved in this period.")).toBeVisible();
    await root.getByRole("button", { name: "Choose another period" }).click();
    await expect(root.locator("#flow-from")).toBeFocused();
    await page.keyboard.press("m");
    await page.keyboard.press("[");
    await expect(root.getByRole("button", { name: "Hide amounts" })).toBeVisible();
    await expect(root.locator("#flow-from")).toHaveValue("2026-10-01");
    await root.getByRole("button", { name: "Choose another period" }).click();
    await expect(root.locator("#flow-from")).toBeFocused();
    expect(errors).toEqual([]);
  });
  test("[control:S4-REFRESH] a private Activity updates totals in place and preserves unavailable states", async ({
    page,
    mintedUser,
  }) => {
    const { income } = fixture(mintedUser.id);
    const errors = errorsOn(page);
    await signInWithLink(stack, page, mintedUser.email);
    await page.goto(route);
    const root = page.locator(flow);
    const bridge = page.locator('[data-slot="realtime-bridge"]').first();
    await expect(bridge).toHaveAttribute("data-realtime-status", "subscribed", { timeout: 10000 });
    const space = z.guid().parse(await bridge.getAttribute("data-realtime-space"));
    await expect(root.locator("dd").first()).toHaveText("£2,800.00");
    const origin = await page.evaluate(() => performance.timeOrigin);
    const activity = crypto.randomUUID();
    runPsql(
      stack.dbUrl,
      `
    begin;
    update public.transactions set amount_minor=283000,base_amount_minor=283000 where id='${income}';
    insert into public.activities(id,space_id,type,band,priority,actor_kind,dedup_key,correlation_id)
      values ('${activity}','${space}','rollup_rebuilt','audit',4,'system','${activity}','${activity}');
    commit;`,
    );
    await expect(bridge).toHaveAttribute(
      "data-last-realtime-event",
      "activities:INSERT:" + activity,
      { timeout: 30000 },
    );
    await expect(root.locator("dd").first()).toHaveText("£2,830.00");
    expect(await page.evaluate(() => performance.timeOrigin)).toBe(origin);
    runPsql(
      stack.dbUrl,
      `insert into public.accounts (space_id,name,kind,classification,currency,manual,history_complete_from) values ('${space}','Recent','checking','asset','GBP',true,'2026-09-10')`,
    );
    await page.reload();
    await expect(root).toContainText("History before 10 Sept 2026 is incomplete.");
    await expect(root.locator('[data-slot="pre-history"]')).toBeVisible();
    runPsql(
      stack.dbUrl,
      `insert into public.base_currency_runs (space_id,from_currency,to_currency,status) values ('${space}','GBP','EUR','running')`,
    );
    await page.reload();
    await expect(root).toContainText("Changing the base currency from GBP to EUR.");
    runPsql(
      stack.dbUrl,
      `update public.base_currency_runs set status='failed',finished_at=now() where space_id='${space}'`,
    );
    await page.reload();
    await expect(root).toContainText("The change from GBP to EUR failed.");
    runPsql(
      stack.dbUrl,
      `update public.transactions set fx_rate=null,fx_rate_date=null,base_currency=null,base_amount_minor=null where space_id='${space}'`,
    );
    await page.reload();
    await expect(root).toContainText("Not available");
    await expect(root).not.toContainText("£0");
    expect(errors).toEqual([]);
  });
  test("[control:S4-OTHER] the second Space shows its own report", async ({ page }) => {
    const errors = errorsOn(page);
    await signInWithLink(stack, page, "other@sumdoor.localhost");
    await page.goto("/flow?period=month&from=2026-10-01");
    await expect(page.locator(flow).locator("dd").nth(1)).toHaveText("€39.90");
    await expect(page.locator(flow)).not.toContainText("£2,800.00");
    await capture(page, "flow--as-other", '[data-slot="flow"] [data-flow-kind="node"]');
    expect(errors).toEqual([]);
  });
  test("loading, failure and retry keep the requested basis", async ({ page, mintedUser }) => {
    fixture(mintedUser.id);
    const errors = errorsOn(page);
    await signInWithLink(stack, page, mintedUser.email);
    await page.goto("/flow");
    const root = page.locator(flow);
    await expect(root.locator(groceries)).toBeVisible();
    const pattern = /\/trpc\/reports\.sankey.*cash/;
    const pending = Promise.withResolvers<void>();
    await page.route(pattern, async (route) => {
      await pending.promise;
      await route.abort();
    });
    await root.getByRole("button", { name: "Cash" }).click();
    try {
      await expect(root.locator('[data-slot="skeleton"]')).toBeVisible();
    } finally {
      pending.resolve();
    }
    await expect(root.getByRole("alert")).toContainText("Money flow could not load.", {
      timeout: 15000,
    });
    await page.unroute(pattern);
    await root.getByRole("button", { name: "Try again" }).click();
    await expect(root.locator('[data-slot="chart-shell"]')).toHaveAccessibleName(/Cash/);
    expect(errors).toEqual([]);
  });
  test("no accounts offer the Add data sheet", async ({ page, mintedUser }) => {
    await signInWithLink(stack, page, mintedUser.email);
    await page.goto("/flow");
    await expect(page.locator('[data-variant="no_data"]')).toBeVisible();
    await page.getByRole("button", { name: "Add your data" }).click();
    await expect(page).toHaveURL(/sheet=add-data/);
  });
});
