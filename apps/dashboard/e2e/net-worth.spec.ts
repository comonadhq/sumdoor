import { join } from "node:path";

import AxeBuilder from "@axe-core/playwright";
import { expect, type Locator, type Page } from "@playwright/test";
import { z } from "zod";

import { lane } from "./lane";
import { runPsql, signInWithLink, test } from "./sign-in";

const stack = lane();
const slot = (root: Page | Locator, name: string) => root.locator(`[data-slot="${name}"]`);
const widget = (page: Page) => slot(page, "net-worth-widget");
const hero = (page: Page) => slot(page, "net-worth");
const button = (root: Locator, name: string) => root.getByRole("button", { name, exact: true });

function seed(id: string) {
  const owner = z.uuid().parse(id);
  const space = z
    .uuid()
    .parse(runPsql(stack.dbUrl, `select id from public.spaces where owner_id='${owner}'`));
  runPsql(
    stack.dbUrl,
    `
    begin;
    update public.spaces set base_currency='GBP', home_country='GB' where id='${space}';
    update public.users set locale='en-GB',timezone='Europe/London',onboarded_at=now() where id='${owner}';
    insert into public.accounts(space_id,name,kind,classification,currency,manual,history_complete_from,current_minor,wrapper_code)
      values ('${space}','Rainy day','savings','asset','GBP',true,'2026-05-01',1265000,'gb.isa.cash'),
             ('${space}','Retirement','pension','asset','GBP',true,'2026-05-01',912000,'gb.sipp'),
             ('${space}','Everyday card','credit_card','liability','GBP',false,'2026-05-01',285000,null);
    insert into public.account_balances_daily(space_id,account_id,date,balance_minor,currency,source)
      select space_id,id,date '2026-10-31'-n,
        current_minor + case kind
          when 'savings' then -(n/30)*90000 + (n%30)*1800
          when 'credit_card' then -(n%30)*4200
          else -(n/30)*36000 end,
        currency,'derived'
      from public.accounts cross join generate_series(0,183) n where space_id='${space}' and n not between 99 and 106;
    commit;`,
  );
  return space;
}

function observe(page: Page) {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => {
    if (m.type() === "error" || /hydrat/i.test(m.text())) errors.push(m.text());
  });
  return errors;
}

async function checkAxe(page: Page) {
  const { violations } = await new AxeBuilder({ page }).analyze();
  expect(violations.map((v) => [v.id, v.nodes.map((n) => [n.target, n.failureSummary])])).toEqual(
    [],
  );
}

async function checkCompactWidget(view: Locator, theme: string, width: number) {
  const size = await view.evaluate((scroller) => ({
    height: scroller.closest("article")?.getBoundingClientRect().height,
    content: scroller.scrollHeight,
    available: scroller.clientHeight,
  }));
  expect(size.height).toBe(280);
  expect
    .soft(size.content, `${theme} ${width}px widget height`)
    .toBeLessThanOrEqual(size.available);
  const clipped = await view.evaluate((scroller) => {
    const bounds = scroller.getBoundingClientRect();
    const text = document.createTreeWalker(scroller, NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    const outside = [];
    for (let node = text.nextNode(); node; node = text.nextNode()) {
      if (
        !node.textContent?.trim() ||
        node.parentElement?.closest(".sr-only, details:not([open]) > div")
      )
        continue;
      range.selectNodeContents(node);
      for (const line of range.getClientRects()) {
        if (
          line.top < bounds.top ||
          line.bottom > bounds.bottom ||
          line.left < bounds.left ||
          line.right > bounds.right
        )
          outside.push(node.textContent);
      }
    }
    return outside;
  });
  expect.soft(clipped, `${theme} ${width}px clipped lines`).toEqual([]);
  const twin = slot(view, "data-table-twin");
  await expect(twin).toHaveJSProperty("open", false);
  await Promise.all(
    [
      slot(view, "net-worth-headline"),
      slot(view, "net-worth-change"),
      slot(view, "status-chip").filter({ hasText: "Partial" }),
      slot(view, "net-worth-axis").getByRole("link", { name: "View accounts" }),
      slot(view, "partial-banner"),
      view.getByRole("link", { name: "Show accounts" }),
      button(view, "Hide amounts"),
      twin.locator("summary"),
    ].map((element) => expect.soft(element).toBeInViewport({ ratio: 1 })),
  );
}

async function capture(page: Page, route: string, theme: string, width: number) {
  await page.setViewportSize({ width, height: width === 390 ? 844 : 1000 });
  await page.evaluate((value) => localStorage.setItem("theme", value), theme);
  const response = await page.goto(route);
  const html = (await response?.text()) ?? "";
  const axis = html.match(/<figure data-slot="net-worth-axis".*?<\/figure>/s)?.[0];
  expect(axis).toContain('data-slot="skeleton"');
  expect(axis).toContain('data-slot="data-table-twin"');
  expect(axis).toContain("£18,920.00");
  expect(axis).not.toContain("<svg");
  const view = route === "/" ? widget(page) : hero(page);
  await expect(view.locator(".recharts-line-curve")).toBeVisible();
  await expect(page.locator("html")).toHaveClass(theme === "dark" ? /\bdark\b/ : /\blight\b/);
  await expect(slot(view, "net-worth-hatch")).toBeVisible();
  await expect(slot(view, "partial-banner")).toContainText("1 May 2026");
  await expect(slot(view, "net-worth-gap")).toHaveCount(2);
  if (route === "/accounts") {
    await expect(view.locator(".recharts-area-area")).toHaveCount(2);
    await expect(slot(page, "account-sparkline")).toHaveCount(3);
    await expect(view).toContainText("£2,850.00");
  }
  await page.evaluate(() => document.fonts.ready);
  await page.setViewportSize({
    width,
    height: await page.evaluate(() => document.documentElement.scrollHeight),
  });
  if (route === "/") await checkCompactWidget(view, theme, width);
  await checkAxe(page);
  const path = join(
    import.meta.dirname,
    "screens",
    `${route === "/" ? "home" : "accounts"}__${theme}__${width}.png`,
  );
  const png = await page.screenshot({
    ...(process.env.SUMDOOR_CAPTURE_SCREENS === "1" ? { path } : {}),
    fullPage: true,
    animations: "disabled",
  });
  expect(png.length).toBeLessThanOrEqual(300000);
  expect(png.length).toBeGreaterThan(10000);
}

async function figures(view: Locator) {
  return Promise.all(
    ["net-worth-headline", "net-worth-change", "net-worth-gap"].map((name) =>
      slot(view, name).allTextContents(),
    ),
  );
}

async function masked(view: Locator) {
  await button(view, "Hide amounts").click();
  await expect(button(view, "Show amounts")).toBeVisible();
  await view.locator("summary").click();
  await expect(view.getByRole("table")).toContainText("Hidden amount");
  await expect(view.locator(".recharts-wrapper,number-flow-react,[role=tooltip]")).toHaveCount(0);
  expect(await view.innerHTML()).not.toMatch(/£|18,920|2,850|12,650/);
}

test.describe("Net worth", { tag: "@lane:c" }, () => {
  test.describe.configure({ timeout: 180000 });
  test.use({ freshUserEmail: "net-worth-screens@sumdoor.localhost" });

  test("[control:S3-ROUTES] server figures, gaps and keyboard access agree in both themes and sizes", async ({
    page,
    freshUser,
  }) => {
    seed(freshUser.id);
    const errors = observe(page);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await signInWithLink(stack, page, freshUser.email);
    for (const theme of ["light", "dark"]) {
      for (const width of [1440, 390]) {
        await capture(page, "/", theme, width);
        const home = await figures(widget(page));
        await expect(widget(page).getByRole("link", { name: "Show accounts" })).toHaveAttribute(
          "href",
          "/accounts",
        );
        await capture(page, "/accounts", theme, width);
        expect(await figures(hero(page))).toEqual(home);
      }
    }
    const view = hero(page);
    await expect(slot(view, "net-worth-headline").locator("number-flow-react")).toHaveCount(1);
    await expect(view.locator(".recharts-line-curve")).toHaveAttribute("d", /^M[^M]+M[^M]+$/);
    const cursor = view.getByRole("link", { name: /arrow keys/ });
    await cursor.hover({ position: { x: 1, y: 10 } });
    await expect(slot(view, "daily-composition")).toContainText("31 Oct 2025 to 30 Apr 2026");
    await page.mouse.move(0, 0);
    await button(view, "All").focus();
    await page.keyboard.press("Tab");
    await expect(button(view, "Import a CSV")).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(cursor).toBeFocused();
    await page.keyboard.press("ArrowLeft");
    await expect(slot(view, "daily-composition")).toContainText("30 Oct 2026");
    await expect(slot(view, "net-worth-crosshair")).toBeVisible();
    await page.keyboard.press("Home");
    await expect(slot(view, "daily-composition")).toContainText("31 Oct 2025 to 30 Apr 2026");
    await page.keyboard.press("End");
    await page.keyboard.press("Enter");
    await expect(slot(view, "table-container")).toBeFocused();
    await view.locator("summary").click();
    for (const [range, start] of [
      ["3M", "31 Jul 2026"],
      ["1M", "30 Sept 2026"],
      ["All", "1 May 2026"],
    ] as const) {
      await button(view, range).click();
      await expect(page).toHaveURL(new RegExp("range=" + range));
      await expect(slot(view, "net-worth-axis").locator("time").nth(1)).toHaveText(start);
      await expect(button(view, range)).toHaveAttribute("aria-pressed", "true");
    }
    await page.goBack();
    await expect(button(view, "1M")).toHaveAttribute("aria-pressed", "true");
    await page.reload();
    await expect(button(view, "1M")).toHaveAttribute("aria-pressed", "true");
    await masked(view);
    await expect(slot(page, "account-sparkline")).toHaveCount(0);
    await expect(slot(page, "data-table-row").first()).toBeVisible();
    await expect(slot(page, "data-table-row").filter({ hasText: "£" })).toHaveCount(0);
    await page.goto("/");
    const home = widget(page);
    await home.locator("summary").press("Enter");
    await slot(home, "net-worth-gap").first().scrollIntoViewIfNeeded();
    await expect(slot(home, "net-worth-gap").first()).toBeInViewport({ ratio: 1 });
    await expect(home.getByText("3 of 3 accounts included today.")).toBeInViewport({ ratio: 1 });
    await expect(home.getByText("Liabilities today")).toContainText("£2,850.00");
    await home.locator("summary").press("Enter");
    await masked(home);
    await widget(page).getByRole("link", { name: "Show accounts" }).click();
    await expect(page).toHaveURL(/accounts\?mask=true/);
    await expect(button(hero(page), "Show amounts")).toBeVisible();
    expect(errors).toEqual([]);
  });

  test("[control:S3-SCOPE] two Spaces and scoped report reads", async ({
    page,
    request,
    mintedUser,
    freshUser,
  }) => {
    const foreign = seed(freshUser.id);
    const owner = z.uuid().parse(mintedUser.id);
    runPsql(
      stack.dbUrl,
      `insert into public.accounts(space_id,name,kind,classification,currency,manual,current_minor)
      select id,'Other savings','savings','asset','GBP',true,68301 from public.spaces where owner_id='${owner}'`,
    );
    const errors = observe(page);
    await signInWithLink(stack, page, mintedUser.email);
    await expect(widget(page)).toContainText("£683.01");
    await page.goto("/accounts");
    await expect(hero(page)).toContainText("£683.01");
    await expect(page.getByText("Rainy day")).toHaveCount(0);
    for (const scope of ["reports.read", "accounts.read"]) {
      const key = `sumdoor_pat_${crypto.randomUUID().replaceAll("-", "")}`;
      runPsql(
        stack.dbUrl,
        `insert into private.api_keys(space_id,user_id,name,hash,hint,scopes)
        select id,owner_id,'Net worth',encode(sha256(convert_to('${key}','UTF8')),'hex'),right('${key}',4),array['${scope}']
        from public.spaces where owner_id='${owner}'`,
      );
      const response = await request.get(
        new URL("/v1/reports/net-worth?range=1Y", stack.api).href,
        { headers: { authorization: `Bearer ${key}` } },
      );
      const body = await response.text();
      expect(body).not.toContain(foreign);
      expect(body).not.toContain("Rainy day");
      expect(body).not.toContain("Other savings");
      expect(body).not.toContain("accountId");
      if (scope === "reports.read") {
        expect(response.status()).toBe(200);
        expect(body).toContain("68301");
      } else {
        expect(response.status()).toBe(403);
        expect(body).not.toContain("68301");
      }
    }
    expect(errors).toEqual([]);
  });
});
