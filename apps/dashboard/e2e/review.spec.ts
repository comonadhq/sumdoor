import { readFileSync } from "node:fs";
import { join } from "node:path";

import AxeBuilder from "@axe-core/playwright";
import { expect, type Page } from "@playwright/test";
import { z } from "zod";

import { batchId, confirm, previewTable } from "./fixtures/statement";
import { lane } from "./lane";
import { runPsql, signInWithLink, test } from "./sign-in";

const stack = lane();
const statementHeader = z
  .string()
  .min(1)
  .parse(
    readFileSync(join(import.meta.dirname, "fixtures", "import", "statement.csv"), "utf8").split(
      /\r?\n/,
      1,
    )[0],
  );
const sql = (statement: string) => runPsql(stack.dbUrl, statement);
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const evidence = (page: Page) => page.locator('[data-slot="overlap-evidence"]');
const queue = "/transactions?view=review";

function watchErrors(page: Page) {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (message) => {
    if (message.type() === "error" || /hydrat/i.test(message.text())) errors.push(message.text());
  });
  return errors;
}

async function capture(page: Page, route: string, fullPage = true) {
  const target = process.env.SUMDOOR_CAPTURE_SCREENS;
  const save = target === undefined || target === "1" || target === route;
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.evaluate(() => document.fonts.ready);
  for (const theme of ["light", "dark"]) {
    await page.evaluate((value) => {
      localStorage.setItem("theme", value);
      document.documentElement.classList.remove("light", "dark");
      document.documentElement.classList.add(value);
      document.documentElement.style.colorScheme = value;
    }, theme);
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await page.mouse.move(width - 1, 1);
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.evaluate(
        () =>
          new Promise<void>((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
          ),
      );
      if (fullPage && width === 390)
        await page.setViewportSize({
          width,
          height: await page.evaluate(() => document.documentElement.scrollHeight),
        });
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        width,
      );
      const bytes = await page.screenshot({
        animations: "disabled",
        fullPage,
        ...(save
          ? { path: join(import.meta.dirname, "screens", `${route}__${theme}__${width}.png`) }
          : {}),
      });
      expect(bytes.length).toBeLessThanOrEqual(300000);
      expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
    }
  }
  await page.setViewportSize({ width: 1440, height: 900 });
}

test(
  "[control:B21-QUEUE] statement evidence survives confirmation and a merge can be undone",
  { tag: "@lane:b" },
  async ({ page, mintedUser, browser, request }) => {
    test.setTimeout(120000);
    const errors = watchErrors(page);
    const userId = z.uuid().parse(mintedUser.id);
    const space = z.uuid().parse(sql(`select id from public.spaces where owner_id='${userId}'`));
    sql(`with account as (
    insert into public.accounts(space_id,name,kind,classification,currency,manual,history_complete_from)
    values ('${space}','Everyday','checking','asset','EUR',true,'2026-10-01') returning id)
    insert into public.transactions(space_id,account_id,currency,amount_minor,booked_date,raw_description,status,manual,notes,locked_fields)
    select '${space}',account.id,'EUR',amount,day::date,description,'posted',true,'Keep this note',array['notes'] from account cross join
      (values (-360,'2026-10-03','Harbour tram'),(-1825,'2026-10-09','Orchard Press West')) t(amount,day,description)`);
    sql(`insert into public.transaction_splits(space_id,transaction_id,currency,amount_minor,note)
      select space_id,id,currency,part.amount,part.note from public.transactions
      cross join lateral (values (-125,'Ticket'),(amount_minor+125,'Remainder')) part(amount,note)
      where space_id='${space}'`);
    try {
      await signInWithLink(stack, page, mintedUser.email);
      await page.goto("/import");
      await page.locator("input[type=file]").setInputFiles({
        name: "statement.csv",
        mimeType: "text/csv",
        buffer: Buffer.from(
          [
            statementHeader,
            "2026-10-06;;;Card;Harbour tram;-3,60;;;",
            "2026-10-08;;;Card;Orchard Press;-18,25;;;",
          ].join("\n"),
        ),
      });
      await button(page, "Choose accounts").click();
      await button(page, "Preview transactions").click();
      await expect(previewTable(page)).toContainText("Harbour tram");
      const id = await batchId(page);
      await expect(evidence(page)).toHaveCount(2);
      const before = await evidence(page).allTextContents();
      expect(before).toEqual([
        expect.stringContaining("3 days apart"),
        expect.stringContaining("1 day apart"),
      ]);
      await capture(page, "import--state-overlaps");
      const other = await browser.newContext({ baseURL: stack.dashboard.origin });
      try {
        const foreign = await other.newPage();
        await signInWithLink(stack, foreign, "other@sumdoor.localhost");
        await foreign.goto("/import?batch=" + id);
        await expect(foreign.getByText("This import is unavailable.")).toBeVisible();
        await expect(evidence(foreign)).toHaveCount(0);
        await confirm(page);
        await page.getByRole("link", { name: "Review statement overlaps" }).click();
        await expect(page).toHaveURL(queue);
        await expect(evidence(page)).toHaveCount(2);
        expect((await evidence(page).allTextContents()).sort()).toEqual(before.sort());
        await foreign.goto(queue);
        await expect(foreign.getByText("Everything reconciled")).toBeVisible();
        await expect(evidence(foreign)).toHaveCount(0);
      } finally {
        await other.close();
      }
      await capture(page, "transactions--state-review");
      const cards = page.locator('[data-review-card="duplicate"]');
      await page.keyboard.press("j");
      await expect(cards.nth(1)).toBeFocused();
      await page.keyboard.press("k");
      await expect(cards.first()).toBeFocused();
      for (const tag of ["input", "select", "textarea", "div"]) {
        await page.evaluate((name) => {
          const element = document.createElement(name);
          if (name === "div") element.contentEditable = "true";
          element.id = "editing";
          document.body.append(element);
          element.focus();
        }, tag);
        for (const key of ["j", "k", "m", "l", "d", "u"]) await page.keyboard.press(key);
        await expect(page.locator("#editing")).toBeFocused();
        await page.evaluate(() => document.getElementById("editing")?.remove());
      }
      await page.keyboard.press("m");
      const dialog = page.getByRole("dialog");
      await expect(dialog).toContainText("Keep this note");
      await expect(dialog).toContainText("Ticket");
      await expect(dialog).toContainText("€1.25");
      await expect(dialog).not.toContainText("125 EUR");
      await expect(cards).toHaveCount(2);
      await expect(dialog).toContainText("After the merge");
      expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
      await button(page, "Confirm merge").click();
      await expect(cards).toHaveCount(1);
      await expect(button(page, "Undo")).toBeVisible();
      await page.keyboard.press("u");
      await expect(dialog).toContainText("Undo merge");
      await button(page, "Confirm undo").click();
      await expect(cards).toHaveCount(2);
      await page.keyboard.press("d");
      await expect(cards).toHaveCount(1);
      await page.reload();
      await expect(cards).toHaveCount(1);
      await button(page, "Dismiss").click();
      await expect(page.getByText("Everything reconciled")).toBeVisible();
      sql(`with accounts as (
        insert into public.accounts(space_id,name,kind,classification,currency,manual,history_complete_from)
        select id,a.name,'checking','asset',base_currency,true,'2026-10-01' from public.spaces cross join (values ('Rain'),('Reserve')) a(name) where id='${space}' returning id,name,currency
      ), legs as (
        insert into public.transactions(space_id,account_id,currency,amount_minor,booked_date,raw_description,status,manual,method,base_currency,base_amount_minor,fx_rate,fx_rate_date)
        select '${space}',id,currency,amount,'2026-10-10','Reserve deposit','posted',true,'transfer',currency,amount,1,'2026-10-10'
        from accounts join (values ('Rain',-2300),('Reserve',2300)) v(name,amount) using(name) returning id,amount_minor
      )
      insert into public.transfer_suggestions(space_id,a_id,b_id,kind,status,score,evidence)
      select '${space}',least(a.id,b.id),greatest(a.id,b.id),'transfer','open',0.8500,'{"exact_amount":true}' from legs a cross join legs b where a.amount_minor<0 and b.amount_minor>0`);
      await page.goto("/transactions");
      await button(page, "Review").click();
      await expect(button(page, "Accept transfer")).toBeVisible();
      await page.keyboard.press("l");
      await expect(page.getByText("Everything reconciled")).toBeVisible();
      expect(
        sql(
          `select count(*) from public.transactions where space_id='${space}' and transfer_id is not null and removed_at is null`,
        ),
      ).toBe("2");
      expect(errors).toEqual([]);
    } finally {
      const paths = sql(`select file_path from public.import_batches where space_id='${space}'`);
      for (const path of paths.split("\n").filter(Boolean)) {
        const response = await request.delete(
          new URL("/storage/v1/object/vault/" + path, stack.supabase).href,
          { headers: { apikey: stack.secretKey } },
        );
        expect(response.ok()).toBe(true);
      }
    }
  },
);

test(
  "[control:B21-BAR] Shift selects a range, cancellation preserves it and decisions respect the remaining card",
  { tag: "@lane:b" },
  async ({ page, mintedUser }) => {
    test.setTimeout(120000);
    const errors = watchErrors(page);
    const userId = z.uuid().parse(mintedUser.id);
    const space = z.uuid().parse(sql(`select id from public.spaces where owner_id='${userId}'`));
    const fixture = readFileSync(
      join(import.meta.dirname, "fixtures/duplicate-review.sql"),
      "utf8",
    );
    sql(fixture.replace("SPACE_ID", space));
    await signInWithLink(stack, page, mintedUser.email);
    await page.goto(queue);
    const cards = page.locator('[data-review-card="duplicate"]');
    const boxes = cards.getByRole("checkbox");
    const bar = page.getByRole("region", { name: "Selected pairs" });
    const merge = bar.getByRole("button", { name: "Merge", exact: true });
    const dialog = page.getByRole("dialog");
    await expect(boxes).toHaveCount(3);
    await boxes.first().click();
    await boxes.last().click({ modifiers: ["Shift"] });
    await expect(bar).toContainText("3 pairs selected");
    await boxes.last().click();
    await expect(bar).toContainText("2 pairs selected");
    await expect(boxes.nth(1)).toBeChecked();
    await expect(boxes.last()).not.toBeChecked();
    await capture(page, "transactions--state-review-selected", false);
    await merge.click();
    await expect(dialog).toContainText("Merge 2 pairs?");
    await expect(dialog).toContainText("Return ticket");
    await expect(dialog).toContainText("Cookbook");
    await expect(dialog).not.toContainText("Birch Café");
    await capture(page, "transactions--state-review-confirmation", false);
    await page.keyboard.press("Escape");
    await expect(merge).toBeFocused();
    await expect(bar).toContainText("2 pairs selected");
    await button(page, "Clear").click();
    await expect(boxes.first()).toBeFocused();
    await expect(bar).toHaveCount(0);
    await expect(cards).toHaveCount(3);
    expect(
      sql(`select count(*) from duplicate_candidates where space_id='${space}' and status='open'`),
    ).toBe("3");
    await page.keyboard.press("Space");
    await boxes.nth(1).click();
    await merge.click();
    await button(page, "Confirm merge").click();
    await expect(cards).toHaveCount(1);
    await expect(cards.first()).toContainText("Birch Café");
    await expect(bar).toHaveCount(0);
    await button(page, "Undo").click();
    await button(page, "Confirm undo").click();
    await expect(cards).toHaveCount(2);
    await boxes.first().click();
    await boxes.last().click({ modifiers: ["Shift"] });
    await bar.getByRole("button", { name: "Dismiss" }).click();
    await expect(cards).toHaveCount(0);
    await page.reload();
    await expect(page.getByText("Everything reconciled")).toBeVisible();
    await expect(page.getByText(/Last checked at .*\d.*\./)).toBeVisible();
    await capture(page, "transactions--state-review-empty", false);
    expect(errors).toEqual([]);
  },
);

test(
  "a pending tie opens the chosen transaction and dismisses only the focused match",
  { tag: "@lane:b" },
  async ({ page, mintedUser }) => {
    test.setTimeout(120000);
    const errors = watchErrors(page);
    const userId = z.uuid().parse(mintedUser.id);
    const space = z.uuid().parse(sql(`select id from public.spaces where owner_id='${userId}'`));
    const fixture = readFileSync(join(import.meta.dirname, "fixtures/pending-review.sql"), "utf8");
    sql(fixture.replace("SPACE_ID", space));
    const second = z
      .uuid()
      .parse(
        sql(
          `select id from public.transactions where space_id='${space}' and provider_txn_id='second'`,
        ),
      );
    await signInWithLink(stack, page, mintedUser.email);
    await page.goto(queue);
    const card = page.locator('[data-review-card="needs_review"]');
    const matches = card.locator('[data-slot="pending-match"]');
    await expect(matches).toHaveText([/PENDING - Birch Café/, /SQ \*Birch Café/]);
    await capture(page, "transactions--state-review-tie");
    await card.focus();
    await page.keyboard.press("d");
    await expect(matches).toHaveCount(2);
    const inspect = button(page, "Open transaction for pending match 2");
    await inspect.press("Enter");
    await expect(page).toHaveURL(new RegExp(second));
    await expect(page.locator('[data-slot="transaction-sheet"]')).toContainText("SQ *Birch Café");
    await page.keyboard.press("Escape");
    await expect(page).toHaveURL(queue);
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await button(page, "Dismiss pending match 2").press("d");
    await expect(matches).toHaveText([/PENDING - Birch Café/]);
    await button(page, "Dismiss pending match 1").press("Space");
    await expect(page.getByText("Everything reconciled")).toBeVisible();
    expect(errors).toEqual([]);
  },
);
