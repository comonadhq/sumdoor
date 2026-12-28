import { statSync } from "node:fs";
import { join } from "node:path";

import AxeBuilder from "@axe-core/playwright";
import { expect, type Page } from "@playwright/test";
import { generateTotpCode } from "@sumdoor/supabase/test/totp";
import { z } from "zod";

import { lane } from "./lane";
import { runPsql, signInWithLink, test } from "./sign-in";

const stack = lane();
async function checkPage(page: Page, route: string, theme: string, width: number) {
  await page.evaluate(() => document.fonts.ready);
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
    .toBeLessThanOrEqual(width);
  const { violations } = await new AxeBuilder({ page }).analyze();
  expect(violations.map(({ id, nodes }) => ({ id, nodes: nodes.map((n) => n.target) }))).toEqual(
    [],
  );
  const path = join(import.meta.dirname, "screens", `admin-${route}__${theme}__${width}.png`);
  await page.screenshot({ path, animations: "disabled" });
  expect(statSync(path).size).toBeLessThanOrEqual(300000);
}

test("@lane:c [control:B18-ADMIN] deny AAL1 and missing authority, then review before onboarding", async ({
  page,
  mintedUser,
  freshUser,
}) => {
  test.setTimeout(120000);
  const id = z.uuid().parse(mintedUser.id);
  const submitter = z.uuid().parse(freshUser.id);
  const merchantId = crypto.randomUUID(),
    submissionId = crypto.randomUUID();
  const fixtures = Array.from({ length: 4 }, () => crypto.randomUUID());
  const db = (sql: string) => runPsql(stack.dbUrl, sql);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await signInWithLink(stack, page, mintedUser.email);
  db(
    `insert into private.platform_admin(user_id,capabilities) values('${id}',array['governance']);`,
  );
  await page.goto("/admin/submissions");
  await expect(page.getByRole("heading", { name: "Submissions" })).toHaveCount(0);
  await expect(page.getByText("404", { exact: true })).toBeVisible();
  await page.goto("/settings/developer");
  await page.getByTestId("developer-aal2-setup-trigger").click();
  const secret = await page.getByTestId("mfa-totp-secret").inputValue();
  await page.locator("#developer-mfa-code").fill(generateTotpCode(secret, Date.now()));
  await page.getByTestId("mfa-verify-submit").click();
  await expect(page.getByTestId("create-api-key-trigger")).toBeEnabled();
  db(`update private.platform_admin set capabilities=array['support'] where user_id='${id}';`);
  await page.goto("/admin/audit");
  await expect(page.getByText("404", { exact: true })).toBeVisible();
  db(`update private.platform_admin set capabilities=array['governance'] where user_id='${id}';
    update public.users set onboarded_at=null where id='${id}';
    update public.spaces set base_currency=null,home_country=null where owner_id='${id}';
    insert into public.merchants(id,slug,canonical_name,status,domain) values
      ('${merchantId}','${merchantId}','Fern & Field','approved','fern-field.ie'),
      ('${fixtures[0]}','${fixtures[0]}','Cedar Press','approved','cedar-press.ie'),
      ('${fixtures[1]}','${fixtures[1]}','Juniper Books','pending','juniper-books.ie'),
      ('${fixtures[2]}','${fixtures[2]}','Otter Cycles','approved','otter-cycles.ie'),
      ('${fixtures[3]}','${fixtures[3]}','Willow Bakery','approved','willow-bakery.ie');
    insert into public.merchant_submissions(id,space_id,kind,descriptor,proposed_name,domain,created_at)
    select '${submissionId}',id,'new','fern field coffee','Fern & Field Coffee','fern-field.ie','2026-10-20'
    from public.spaces where owner_id='${submitter}';`);
  try {
    const confirm = page.getByRole("dialog").getByRole("button", { name: "Confirm decision" });
    await page.goto("/admin/merchants");
    const row = page.getByRole("listitem").filter({ hasText: "Fern & Field" });
    await row.getByRole("button", { name: "Review details" }).press("Enter");
    await row.getByRole("button", { name: "Remove logo" }).click();
    await expect(page.getByRole("dialog")).toContainText("fewer than 3");
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await row.getByRole("button", { name: "Remove logo" }).click();
    await confirm.click();
    await expect(row).toContainText("Logos hidden");
    for (const theme of ["light", "dark"]) {
      await page.evaluate((value) => localStorage.setItem("theme", value), theme);
      for (const width of [1440, 390]) {
        await page.setViewportSize({ width, height: 900 });
        for (const [route, heading] of [
          ["merchants", "Merchants"],
          ["submissions", "Submissions"],
          ["audit", "Audit log"],
        ] as const) {
          await page.goto(route === "merchants" ? "/admin/merchants?q=Fern" : `/admin/${route}`);
          await expect(page.getByRole("heading", { name: heading, exact: true })).toBeVisible();
          if (route === "merchants") {
            await row.getByRole("button", { name: "Review details" }).click();
            const domain = row.getByLabel("Public domain");
            await expect(domain).toBeEditable();
            await expect(domain).toHaveValue("fern-field.ie");
          }
          if (route === "submissions") {
            await expect(
              page
                .getByRole("article")
                .filter({ hasText: "Fern & Field Coffee" })
                .getByLabel("Public domain"),
            ).toHaveValue("");
            await expect(page.getByText("Untrusted submission").first()).toBeVisible();
            await expect(page.getByText("fewer than 3").first()).toBeVisible();
          }
          if (route === "audit") {
            await expect(page.getByText(merchantId, { exact: true })).toBeVisible();
            await expect(page.locator("time").first()).toContainText("UTC");
          }
          await expect
            .poll(() => page.evaluate(() => document.documentElement.classList.contains("dark")))
            .toBe(theme === "dark");
          await checkPage(page, route, theme, width);
        }
      }
    }
    await page.getByRole("link", { name: "Submissions" }).press("Enter");
    const proposal = page.getByRole("article").filter({ hasText: "Fern & Field Coffee" });
    await expect(proposal.getByLabel("Public name")).toHaveValue("");
    await proposal.getByRole("button", { name: "Reject" }).press("Enter");
    await confirm.press("Enter");
    await expect(proposal).toHaveCount(0);
    expect(db(`select status from public.merchant_submissions where id='${submissionId}'`)).toBe(
      "rejected",
    );
  } finally {
    db(`delete from public.merchant_submissions where id='${submissionId}';
      delete from public.merchants where id in ('${[merchantId, ...fixtures].join("','")}');`);
  }
});
