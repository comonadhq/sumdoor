import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import AxeBuilder from "@axe-core/playwright";
import { expect, type Page } from "@playwright/test";
import { z } from "zod";

import { lane, REPO_ROOT } from "./lane";
import { runPsql, signInWithLink, test } from "./sign-in";

const stack = lane();
const owner = "owner@sumdoor.localhost";
const other = "other@sumdoor.localhost";
const item = "b1900000-0000-4000-8000-000000000004";
const suggestion = "b1900000-0000-4000-8100-000000000004";
const sql = (query: string) => runPsql(stack.dbUrl, query);
const storage = (path: string) => new URL("/storage/v1/object/vault/" + path, stack.supabase).href;
const headers = { apikey: stack.secretKey };
const bridge = '[data-slot="realtime-bridge"][data-realtime-status="subscribed"]';

function email(userId?: string) {
  return execFileSync(
    "bun",
    ["apps/api/src/__tests__/inbox-email.ts", ...(userId ? [userId] : [])],
    { cwd: REPO_ROOT, env: { ...process.env, DATABASE_URL: new URL(stack.dbUrl).href } },
  );
}

async function capture(page: Page, prefix: string) {
  const address = page.getByText(/[a-z0-9]{10}@inbox\.sumdoor\.com/);
  const original = (await address.allTextContents())[0];
  if (original) {
    const sample = prefix.endsWith("--as-other") ? "0000000002" : "0000000001";
    await address.evaluate((node, slug) => {
      node.textContent = node.textContent.replace(/[a-z0-9]{10}@inbox/, slug + "@inbox");
    }, sample);
  }
  await page.evaluate(() => document.fonts.ready);
  await page.emulateMedia({ reducedMotion: "reduce" });
  for (const theme of ["light", "dark"]) {
    await page.evaluate((value) => {
      localStorage.setItem("theme", value);
      document.documentElement.classList.remove("light", "dark");
      document.documentElement.classList.add(value);
      document.documentElement.style.colorScheme = value;
    }, theme);
    for (const width of [390, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      const drawer = page.locator('[data-slot="drawer-content"]');
      if (await drawer.isVisible())
        await expect
          .poll(() => drawer.evaluate((node) => Math.round(node.getBoundingClientRect().right)))
          .toBe(width);
      const file = page.getByRole("link", { name: "View original in Inbox" });
      if (await file.isVisible()) await file.scrollIntoViewIfNeeded();
      const { violations } = await new AxeBuilder({ page }).analyze();
      expect(
        violations.map((v) => [v.id, v.nodes.map((n) => n.target)]),
        prefix + " " + theme + " " + width,
      ).toEqual([]);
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
  if (original)
    await address.evaluate((node, text) => {
      node.textContent = text;
    }, original);
}

test.describe("Inbox", { tag: "@lane:c" }, () => {
  test.describe.configure({ timeout: 180000 });
  test("[control:INBOX-PREVIEW] owner can inspect the evidence, confirm, follow the canonical link and unmatch", async ({
    page,
    request,
  }) => {
    const spaceId = z.uuid().parse(sql("select space_id from inbox_items where id='" + item + "'"));
    for (const name of ["paper", "market"]) {
      const data = readFileSync(join(import.meta.dirname, "fixtures", "inbox-" + name + ".png"));
      const saved = await request.post(storage(spaceId + "/inbox/" + name + ".png"), {
        headers: { ...headers, "content-type": "image/png", "x-upsert": "true" },
        data,
      });
      expect(saved.ok()).toBe(true);
    }
    await signInWithLink(stack, page, owner);
    const reads: string[] = [];
    page.on("request", (req) => {
      if (req.url().includes("inbox.list")) reads.push("list");
    });
    await page.goto("/inbox");
    const paper = page.getByRole("button", { name: /Paper and Pine Home/ });
    const dialog = page.getByRole("dialog");
    await expect(paper).toBeVisible();
    await expect(page.locator(bridge)).toBeAttached();
    expect(reads).toEqual([]);
    await capture(page, "inbox");
    await page.getByLabel("Email address or domain").fill("@example.test");
    await page.getByRole("button", { name: "Block sender" }).click();
    const pattern = page.getByText("@example.test", { exact: true });
    await expect(pattern).toBeVisible();
    await pattern.locator("..").getByRole("button", { name: "Allow" }).click();
    await expect(pattern).toHaveCount(0);
    await page.getByRole("button", { name: /Field Market/ }).click();
    await expect(dialog.getByText(/no amount or currency/)).toBeVisible();
    await expect(dialog.getByRole("img")).toBeVisible();
    await capture(page, "inbox--state-missing");
    await dialog.getByRole("button", { name: "Create transaction" }).click();
    await expect(page).toHaveURL(/sheet=inbox-create/);
    await expect(dialog.getByLabel("Description")).toHaveValue("Field Market");
    await expect(dialog.getByRole("button", { name: "Create transaction" })).toBeDisabled();
    await capture(page, "inbox--state-create");
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await paper.focus();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/sheet=inbox-preview/);
    await expect(dialog.getByText(/The name matches/)).toBeVisible();
    await expect(dialog.getByRole("img")).toBeVisible();
    await capture(page, "inbox--state-suggestion");
    try {
      await dialog.getByRole("button", { name: "Confirm match" }).click();
      await dialog.getByRole("link", { name: "View transaction" }).click();
      await expect(page).toHaveURL(/transactions.*sheet=transaction/);
      const file = dialog.getByRole("link", { name: "View original in Inbox" });
      await expect(file).toBeVisible();
      await expect(
        dialog.locator('[data-slot="transaction-files"]').getByRole("button", { name: /Remove/ }),
      ).toHaveCount(0);
      await capture(page, "transactions--state-inbox");
      await file.click();
      await expect(page).toHaveURL(new RegExp("inbox.*" + item));
      await dialog.getByRole("button", { name: "Unmatch" }).click();
      await expect(dialog.getByRole("button", { name: "Find matches" })).toBeVisible();
    } finally {
      sql(`begin;
    delete from public.attachments where inbox_item_id='${item}';
    update public.match_suggestions set status='open',decided_at=null,evidence=evidence-'decisionId' where id='${suggestion}';
    update public.inbox_items set status='suggested' where id='${item}';
    commit;`);
    }
  });
  test("[control:INBOX-EMPTY] other User has an empty Inbox and can skip the optional step from Home", async ({
    page,
  }) => {
    await signInWithLink(stack, page, other);
    await expect(page.getByText("Set up your Inbox")).toBeVisible();
    await capture(page, "home--as-other");
    await page.goto("/inbox");
    await expect(page.getByText(/Forward receipts and invoices to /)).toBeVisible();
    await expect(page.getByText(/Paper and Pine/)).toHaveCount(0);
    await capture(page, "inbox--as-other");
    await page.goto("/onboarding?step=inbox_address");
    await expect(page.locator(bridge)).toBeAttached();
    await expect(page.getByText("Skip for now")).toBeVisible();
    await capture(page, "onboarding--state-inbox_address--as-other");
    await page.getByText("Skip for now").click();
    await expect(page).toHaveURL("/");
  });
  test("[control:INBOX-ADDRESS] owner sees the same address in onboarding and the Inbox", async ({
    page,
  }) => {
    await signInWithLink(stack, page, owner);
    await page.goto("/onboarding?step=inbox_address");
    await expect(page.locator(bridge)).toBeAttached();
    await expect(page.getByText("Done", { exact: true })).toBeVisible();
    await capture(page, "onboarding--state-inbox_address");
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
    await page.getByRole("button", { name: "Copy address" }).click();
    await expect(page.getByText("Copied", { exact: true })).toBeVisible();
    const address = await page.evaluate(() => navigator.clipboard.readText());
    expect(address).toMatch(/^[a-z0-9]{10}@inbox\.sumdoor\.com$/);
    await page.goto("/inbox");
    await expect(page.getByText(address, { exact: true })).toBeVisible();
  });
  test("[control:INBOX-CASH] a dropped file needs an explicit signed amount before creation", async ({
    page,
    mintedUser,
    request,
  }) => {
    const spaceId = z.uuid().parse(sql(`select id from spaces where owner_id='${mintedUser.id}'`));
    sql(`insert into public.accounts(space_id,name,kind,classification,currency,manual)
         select id,'Pocket','cash','asset',base_currency,true from public.spaces where id='${spaceId}'`);
    await signInWithLink(stack, page, mintedUser.email);
    await page.goto("/inbox");
    const png = readFileSync(join(import.meta.dirname, "fixtures", "inbox-market.png"));
    const dataTransfer = await page.evaluateHandle((bytes) => {
      const data = new DataTransfer();
      data.items.add(new File([new Uint8Array(bytes)], "market.png", { type: "image/png" }));
      return data;
    }, Array.from(png));
    await page.getByText("Drop a receipt or invoice here").dispatchEvent("drop", { dataTransfer });
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("img")).toBeVisible({ timeout: 15000 });
    const path =
      sql(`update public.inbox_items set type='receipt',status='pending',merchant_guess='Field Market',
        date='2026-10-23' where space_id='${spaceId}' returning file_paths[1]`);
    try {
      await page.reload();
      const create = dialog.getByRole("button", { name: "Create transaction" });
      await create.click();
      const amount = dialog.getByLabel(/^Amount/);
      await expect(amount).toHaveAccessibleDescription("Use a minus sign for money paid out.");
      await amount.fill("invalid");
      await expect(amount).toHaveAttribute("aria-invalid", "true");
      await expect(create).toBeDisabled();
      await amount.fill("-12.50");
      await create.click();
      await expect(dialog).toHaveCount(0);
      await expect(page.getByRole("button", { name: /Field Market/ })).toContainText("Matched");
      expect(
        sql(`select t.amount_minor from public.transactions t join public.attachments a
        on a.transaction_id=t.id where t.space_id='${spaceId}' and a.inbox_item_id is not null`),
      ).toBe("-1250");
    } finally {
      await request.delete(storage(path), { headers });
    }
  });
  test("[control:INBOX-EMAIL] a replayed email promotes one uploaded PDF live", async ({
    page,
    mintedUser,
    request,
  }) => {
    await signInWithLink(stack, page, mintedUser.email);
    await page.goto("/inbox");
    await page
      .locator('input[type="file"]')
      .setInputFiles({ name: "paper.pdf", mimeType: "application/pdf", buffer: email() });
    await expect(page.locator('iframe[title="Document preview"]')).toBeVisible({ timeout: 15000 });
    const read = () =>
      sql(
        `select id,source,file_paths[1] from inbox_items where space_id=(select id from spaces where owner_id='${mintedUser.id}')`,
      );
    const [id, source, path] = read().split("|");
    expect(source).toBe("upload");
    if (!path) throw new Error("No uploaded PDF");
    try {
      await page.goto("/onboarding?step=inbox_address");
      await expect(page.locator(bridge)).toBeAttached();
      await expect(page.getByText("Skip for now")).toBeVisible();
      let navigations = 0;
      page.on("framenavigated", (frame) => {
        if (frame === page.mainFrame()) navigations++;
      });
      email(mintedUser.id);
      expect(read()).toBe([id, "email", path].join("|"));
      await expect(page.locator(bridge)).toHaveAttribute(
        "data-last-realtime-event",
        "inbox_items:UPDATE:" + id,
        { timeout: 30000 },
      );
      await expect(page.getByText("Done", { exact: true })).toBeVisible();
      expect(navigations).toBe(0);
      await page.getByText("Go to Home").click();
      await expect(page).toHaveURL("/");
    } finally {
      await request.delete(storage(path), { headers });
    }
  });
});
