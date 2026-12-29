import { join } from "node:path";

import AxeBuilder from "@axe-core/playwright";
import { expect, type Page } from "@playwright/test";
import { z } from "zod";

import { lane } from "./lane";
import { runPsql, signInWithLink, test } from "./sign-in";

const stack = lane();

async function accessible(page: Page) {
  const { violations } = await new AxeBuilder({ page }).analyze();
  expect(violations).toEqual([]);
}

async function capture(page: Page, name: string) {
  for (const theme of ["light", "dark"]) {
    await page.evaluate((value) => {
      document.documentElement.classList.remove("light", "dark");
      document.documentElement.classList.add(value);
      document.documentElement.style.colorScheme = value;
    }, theme);
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await page.evaluate(() => document.fonts.ready);
      await accessible(page);
      const bytes = await page.screenshot({
        path: join(import.meta.dirname, "screens", `${name}__${theme}__${width}.png`),
        animations: "disabled",
      });
      expect(bytes.length).toBeLessThanOrEqual(300000);
    }
  }
}

test.describe("Merchant directory", { tag: "@lane:c" }, () => {
  test("[control:B18-DIRECTORY] empty, ranked payments, withheld logos and the unresolved tail", async ({
    page,
    mintedUser,
  }) => {
    test.setTimeout(90000);
    await signInWithLink(stack, page, mintedUser.email);
    await page.goto("/merchants");
    await expect(
      page.getByText("Merchants appear as transactions are imported or synced."),
    ).toBeVisible();
    await expect(page.getByRole("link", { name: "Import a CSV" })).toHaveAttribute(
      "href",
      "/import?next=%2Fmerchants",
    );
    await capture(page, "merchants--state-empty");
    const space = z
      .uuid()
      .parse(
        runPsql(stack.dbUrl, `select id from public.spaces where owner_id='${mintedUser.id}'`),
      );
    const account = crypto.randomUUID(),
      market = crypto.randomUUID(),
      books = crypto.randomUUID(),
      rail = crypto.randomUUID();
    runPsql(
      stack.dbUrl,
      `
      insert into public.accounts(id,space_id,name,kind,classification,currency,manual,history_complete_from)
      values ('${account}','${space}','Everyday','checking','asset','GBP',true,'2026-01-01');
      insert into public.merchants(id,slug,canonical_name,status,takedown) values
      ('${market}','${market}','Willow Market','approved',true),
      ('${books}','${books}','Brook Books','approved',false),
      ('${rail}','${rail}','Coast Rail','approved',false);
      insert into public.space_merchant_overrides(space_id,merchant_id,display_name,logo_path)
      values ('${space}','${market}','Willow Grocers','${space}/merchant-logos/${market}.webp');
      insert into public.transactions(space_id,account_id,merchant_id,merchant_source,raw_description,booked_date,
        status,manual,currency,amount_minor,base_amount_minor,base_currency,fx_rate,fx_rate_date)
      select '${space}','${account}',merchant::uuid,case when merchant is null then 'descriptor' else 'exact' end,
        description,day::date,'posted',true,'GBP',amount,base,case when base is not null then 'GBP' end,
        case when base is not null then 1 end,case when base is not null then day::date end
      from (values
        ('${market}','WILLOW MKT 05','2026-10-30',-5245,-5245),
        ('${market}','WILLOW MKT 02','2026-10-22',-2380,-2380),
        ('${books}','BROOK BOOKS','2026-10-29',-1490,-1490),
        ('${rail}','COAST RAIL','2026-10-27',-2825,null),
        (null,'SQ *RIVER CAFE','2026-10-26',-750,-750),
        (null,'SQ *RIVER CAFE','2026-10-19',-480,-480),
        (null,'TST* SUN HOUSE','2026-10-18',-2250,-2250)
      ) as fixtures(merchant,description,day,amount,base);`,
    );
    try {
      await page.reload();
      const top = page.getByRole("table", { name: "Top Merchants" });
      const first = top.getByRole("row").nth(1);
      await expect(first).toContainText("Willow Grocers");
      await expect(first).toContainText("£76.25");
      await expect(first.getByRole("cell", { name: "2", exact: true })).toBeVisible();
      await expect(first.locator('[role="img"]')).toHaveText("WG");
      await expect(first.locator("img")).toHaveCount(0);
      await expect(top.getByRole("row").filter({ hasText: "Coast Rail" })).toContainText(
        "Not available",
      );
      const tail = page.getByRole("table", { name: "Unresolved payments" });
      const review = tail.getByRole("link", { name: /RIVER CAFE/ });
      await expect(review).toBeVisible();
      await capture(page, "merchants");
      await review.press("Enter");
      await expect(page.getByRole("button", { name: "Choose Merchant" })).toBeVisible();
    } finally {
      runPsql(
        stack.dbUrl,
        `
        delete from public.transactions where account_id='${account}';
        delete from public.space_merchant_overrides where space_id='${space}';
        delete from public.merchants where id in ('${market}','${books}','${rail}');`,
      );
    }
  });

  test("[control:B18-CMDK-SCOPE] Merchant results require merchants.read", async ({
    page,
    mintedUser,
  }) => {
    const token = `sumdoor_pat_${crypto.randomUUID().replaceAll("-", "")}`;
    runPsql(
      stack.dbUrl,
      `insert into private.api_keys(space_id,user_id,name,hash,hint,scopes)
      select id,owner_id,'Search',encode(sha256(convert_to('${token}','UTF8')),'hex'),right('${token}',4),array['transactions.read']
      from public.spaces where owner_id='${mintedUser.id}'`,
    );
    await signInWithLink(stack, page, mintedUser.email);
    await page.goto("/merchants");
    await page.route(/\/trpc\/search\.global\?/, (route) =>
      route.continue({
        headers: { ...route.request().headers(), authorization: `Bearer ${token}` },
      }),
    );
    await page.getByTestId("command-trigger").click();
    const response = page.waitForResponse(
      (res) => res.url().includes("/trpc/search.global") && res.request().method() === "GET",
    );
    await page.getByRole("combobox").fill("blue-tit.example");
    expect((await response).ok()).toBe(true);
    await expect(page.getByText("No matching commands.")).toBeVisible();
    await expect(page.getByRole("option")).toHaveCount(0);
  });

  for (const [persona, own, other] of [
    ["owner", "Morning cafe", "Corner cafe"],
    ["other", "Corner cafe", "Morning cafe"],
  ] as const) {
    test(`[control:B18-CMDK] ${persona} searches approved names and returns focus`, async ({
      page,
    }) => {
      test.setTimeout(90000);
      await signInWithLink(stack, page, `${persona}@sumdoor.localhost`);
      await page.goto("/merchants");
      await expect(page.getByRole("heading", { name: "Unresolved payments" })).toBeVisible();
      if (persona === "owner") {
        const older = page.getByRole("button", { name: "Include older payments" });
        await older.click();
        await expect(page.getByText(/100 most recent posted payments/)).toBeVisible();
      }
      const trigger = page.getByTestId("command-trigger");
      await trigger.focus();
      await page.keyboard.press("Meta+k");
      const input = page.getByRole("combobox");
      await input.fill("blue-tit.example");
      const option = page.getByRole("option", { name: new RegExp(own) });
      await expect(option).toBeVisible();
      await expect(page.getByRole("dialog")).not.toContainText(other);
      await input.press("Escape");
      await expect(input).toHaveValue("");
      await input.press("Escape");
      await expect(trigger).toBeFocused();
      await trigger.press("Enter");
      await input.fill("blue-tit.example");
      await expect(option).toBeVisible();
      if (persona === "owner") await capture(page, "merchants--state-search");
      await input.press("ArrowDown");
      await input.press("Enter");
      await expect(page).toHaveURL(/\/merchants\?merchant=b1800000-0000-4000-8000-000000000001/);
      await expect(page.getByRole("heading", { name: own })).toBeVisible();
      await accessible(page);
    });
  }
});
