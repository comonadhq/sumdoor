import { join } from "node:path";

import AxeBuilder from "@axe-core/playwright";
import { expect, type Page } from "@playwright/test";
import { z } from "zod";

import { lane } from "./lane";
import { runPsql, signInWithLink, test } from "./sign-in";

const stack = lane();

async function capture(page: Page, state: string, theme: string, width: number) {
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({
    path: join(
      import.meta.dirname,
      "screens",
      `transactions--merchant-${state}__${theme}__${width}.png`,
    ),
    animations: "disabled",
  });
  const { violations } = await new AxeBuilder({ page }).analyze();
  expect(violations).toEqual([]);
}

for (const theme of ["light", "dark"])
  for (const width of [1440, 390]) {
    test(`@lane:c [control:B18-PICKER] Merchant picker, consent and quota in ${theme} at ${width}`, async ({
      page,
      mintedUser,
      request,
    }) => {
      test.setTimeout(90000);
      const userId = z.uuid().parse(mintedUser.id);
      const id = crypto.randomUUID(),
        merchantId = crypto.randomUUID();
      runPsql(
        stack.dbUrl,
        `
 insert into public.merchants(id,slug,canonical_name,status,domain)
 values ('${merchantId}','${merchantId}','Birch & Fern','approved','birch-fern.ie');
 with account as (
 insert into public.accounts(space_id,name,kind,classification,currency,manual,history_complete_from)
 select id,'Everyday','checking','asset','GBP',true,'2026-01-01' from public.spaces where owner_id='${userId}' returning id,space_id)
 insert into public.transactions(id,space_id,account_id,currency,raw_description,amount_minor,status,manual,booked_date)
 select '${id}',space_id,id,'GBP','SQ *BIRCH AND FERN',-2650,'posted',true,'2026-10-16' from account;`,
      );
      const spaceId = z
        .uuid()
        .parse(runPsql(stack.dbUrl, `select space_id from public.transactions where id='${id}'`));
      try {
        await page.setViewportSize({ width, height: 900 });
        await page.addInitScript((value) => localStorage.setItem("theme", value), theme);
        await signInWithLink(stack, page, mintedUser.email);
        const path = `/transactions?from=2026-10-01&to=2026-10-31&sheet=transaction&id=${id}`;
        await page.goto(path);
        const sheet = page.locator('[data-slot="transaction-sheet"]');
        const choose = sheet.getByRole("button", { name: "Choose Merchant" });
        await expect(choose).toBeVisible();
        await choose.press("Enter");
        const dialog = page.locator('[data-slot="dialog-content"]');
        const search = dialog.getByRole("textbox", { name: "Search by name or website" });
        await search.fill("Birch");
        const result = dialog.getByRole("button", { name: /Birch & Fern/ }).first();
        await expect(result).toBeVisible();
        await capture(page, "picker", theme, width);
        await result.press("Enter");
        await expect(sheet.getByRole("heading", { name: "Birch & Fern" })).toBeVisible();
        await expect(sheet.locator('[data-slot="transaction-lock"]')).toContainText("Merchant");
        await sheet.getByRole("button", { name: "Edit private details" }).press("Enter");
        await dialog.getByLabel("Nice name").fill("Birch Studio");
        await dialog.locator('input[type="file"]').setInputFiles({
          name: "synthetic.png",
          mimeType: "image/png",
          buffer: Buffer.from(
            "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
            "base64",
          ),
        });
        await dialog.getByRole("button", { name: "Save details" }).click();
        await expect(sheet.getByRole("heading", { name: "Birch Studio" })).toBeVisible();
        const signed = /\/storage\/v1\/object\/sign\/vault\/.+\/merchant-logos\/.+\.webp\?token=/;
        await expect(sheet.locator("img").first()).toHaveAttribute("src", signed);
        runPsql(
          stack.dbUrl,
          `update public.transactions set display_name='Birch Studio', locked_fields=array_append(locked_fields,'display_name') where id='${id}'`,
        );
        await page.reload();
        await expect(sheet.locator('[data-slot="transaction-lock"]')).toContainText(
          "Merchant, Nice name",
        );
        await page.keyboard.press("Escape");
        await expect(sheet).toHaveCount(0);
        const row = page.locator('[data-slot="transaction-name"]').first();
        await expect(row).toContainText("Birch Studio");
        await expect(row.locator('[data-slot="transaction-lock"]')).toContainText(
          "Merchant, Nice name",
        );
        await expect(row.locator("img")).toHaveAttribute("src", signed);
        const second = crypto.randomUUID();
        runPsql(
          stack.dbUrl,
          `insert into public.transactions(id,space_id,account_id,currency,raw_description,amount_minor,status,manual,booked_date)
 select '${second}',space_id,account_id,'GBP','SQ *WILLOW BOOKS',-1495,'posted',true,'2026-10-20' from public.transactions where id='${id}'`,
        );
        await page.goto(path.replace(id, second));
        async function propose() {
          await choose.press("Enter");
          await dialog.getByRole("button", { name: "Propose a new Merchant" }).press("Enter");
          await expect(dialog).toContainText(
            "The bank description of this payment and the name and website you enter go to Sumdoor's reviewer; nothing else from your account does.",
          );
          await expect(dialog).toContainText(
            "If approved, the name, website and description join Sumdoor's shared directory and stay there if you later delete your account.",
          );
          await dialog.getByLabel("Merchant name").fill("Willow Books");
          await dialog.getByLabel("Website domain").fill("willow-books.ie");
          const submit = dialog.getByRole("button", { name: "Submit new" });
          await expect(submit).toBeDisabled();
          await dialog.getByRole("checkbox").press("Space");
          await expect(submit).toBeEnabled();
          return submit;
        }
        const submit = await propose();
        await capture(page, "submission", theme, width);
        await submit.press("Enter");
        await expect(sheet.getByRole("heading", { name: "Willow Books" })).toBeVisible();
        await expect(sheet).toContainText("Sent for review.");
        runPsql(
          stack.dbUrl,
          `insert into public.merchant_submissions(space_id,kind,descriptor,proposed_name)
 select space_id,'new','example','Example' from public.transactions cross join generate_series(1,9) where id='${id}'`,
        );
        await (await propose()).press("Enter");
        await expect(dialog.getByRole("alert")).toContainText("10 open submissions");
        await capture(page, "refusal", theme, width);
        await page.keyboard.press("Escape");
        await expect(dialog).toHaveCount(0);
      } finally {
        const logoPath = runPsql(
          stack.dbUrl,
          `select logo_path from public.space_merchant_overrides where space_id='${spaceId}' and merchant_id='${merchantId}'`,
        );
        if (logoPath) {
          const removed = await request.delete(
            new URL("/storage/v1/object/vault", stack.supabase).href,
            {
              headers: { apikey: stack.secretKey },
              data: { prefixes: [logoPath] },
            },
          );
          expect(removed.ok()).toBe(true);
        }
        runPsql(
          stack.dbUrl,
          `delete from public.transactions where id='${id}';
 delete from public.space_merchant_overrides where merchant_id='${merchantId}';
 delete from public.merchant_aliases where merchant_id='${merchantId}';
 delete from public.merchants where id='${merchantId}'`,
        );
      }
    });
  }
