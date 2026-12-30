import { join } from "node:path";

import AxeBuilder from "@axe-core/playwright";
import { expect, type Page } from "@playwright/test";
import { z } from "zod";

import { lane } from "./lane";
import { runPsql, signInWithLink, test } from "./sign-in";

const stack = lane();
const sql = (statement: string) => runPsql(stack.dbUrl, statement);
const bell = (page: Page) => page.getByTestId("notification-center-trigger");
const badge = (page: Page) => bell(page).locator('[data-slot="unread-count"]');
const bridge = (page: Page) => page.locator('[data-slot="realtime-bridge"]');

async function capture(page: Page, route: string) {
  const dropdown = route === "home--state-notifications";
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
      await expect(page.locator('[data-slot="sidebar"]')).toHaveAttribute("data-expanded", "false");
      if (dropdown) {
        await bell(page).press("Enter");
        await expect(page.getByRole("link", { name: "View all notifications" })).toBeVisible();
      }
      await page.evaluate(
        () =>
          new Promise<void>((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
          ),
      );
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        width,
      );
      const bytes = await page.screenshot({
        animations: "disabled",
        fullPage: !dropdown,
        path: join(import.meta.dirname, "screens", `${route}__${theme}__${width}.png`),
      });
      expect(bytes.length).toBeLessThanOrEqual(300000);
      const { violations } = await new AxeBuilder({ page }).analyze();
      expect(
        violations.map((v) => [v.id, v.nodes.map((n) => [n.target, n.failureSummary])]),
      ).toEqual([]);
      if (dropdown) {
        await page.keyboard.press("Escape");
        await expect(bell(page)).toBeFocused();
      }
    }
  }
  await page.setViewportSize({ width: 1440, height: 900 });
}

test.use({ freshUserEmail: "notices@sumdoor.localhost" });
test(
  "[control:B16B-LIVE] the bell and list follow private Broadcast across owner sessions",
  { tag: "@lane:b" },
  async ({ page, browser, request, freshUser, mintedUser }) => {
    test.setTimeout(120000);
    const owner = z.uuid().parse(freshUser.id);
    const other = z.uuid().parse(mintedUser.id);
    const key = "sumdoor_pat_" + crypto.randomUUID().replaceAll("-", "");
    sql(`update public.spaces set home_country='IE',base_currency='EUR' where owner_id='${owner}';
    update public.users set locale='en-IE',timezone='Europe/Dublin',onboarded_at='2026-10-01' where id='${owner}';
    insert into private.api_keys(space_id,user_id,name,hash,hint,scopes)
    select id,owner_id,'Centre',encode(sha256(convert_to('${key}','UTF8')),'hex'),right('${key}',4),array['notifications.read','notifications.write']
    from public.spaces where owner_id='${other}'`);
    const second = await browser.newContext({ baseURL: stack.dashboard.origin });
    const outside = await browser.newContext({ baseURL: stack.dashboard.origin });
    try {
      const live = await second.newPage();
      const foreign = await outside.newPage();
      const errors: string[] = [];
      for (const tab of [page, live, foreign]) {
        tab.on("pageerror", (error) => errors.push(error.message));
        tab.on("console", (message) => {
          if (message.type() === "error" || /hydrat/i.test(message.text()))
            errors.push(message.text());
        });
      }
      await signInWithLink(stack, page, freshUser.email);
      await signInWithLink(stack, live, freshUser.email);
      await signInWithLink(stack, foreign, mintedUser.email);
      for (const tab of [page, live, foreign])
        await expect(bridge(tab)).toHaveAttribute("data-realtime-status", "subscribed", {
          timeout: 10000,
        });
      await live.goto("/notifications");
      await expect(live.getByRole("heading", { name: "No notifications yet" })).toBeVisible();
      await capture(live, "notifications--state-empty");
      const navigations: string[] = [];
      live.on("framenavigated", (frame) => {
        if (frame === live.mainFrame()) navigations.push(frame.url());
      });
      const received: string[] = [];
      foreign.on("request", (req) => {
        if (req.url().includes("notifications.list")) received.push(req.method());
      });
      const id = crypto.randomUUID();
      sql(`insert into public.activities(id,space_id,user_id,type,band,priority,actor_kind,door,status,group_id,dedup_key,correlation_id,created_at)
      select f.id,s.id,s.owner_id,kind,'notify',priority,'system','job',status,group_id,f.id::text,f.id::text,f.created_at
      from public.spaces s cross join (values
        ('${id}'::uuid,'duplicate_found',3,'unread','statement','2026-10-30 09:01+00'::timestamptz),
        (gen_random_uuid(),'import_completed',3,'unread','statement','2026-10-30 09:00+00'::timestamptz),
        (gen_random_uuid(),'base_currency_changed',2,'read','profile','2026-10-27 15:00+00'::timestamptz)
      ) f(id,kind,priority,status,group_id,created_at)
      where s.owner_id='${owner}'`);
      await expect(badge(live)).toHaveText("2");
      await expect(live.getByText("Possible duplicates")).toBeVisible();
      await expect(badge(page)).toHaveText("2");
      await capture(page, "home--state-notifications");
      await bell(page).press("Enter");
      await page.getByRole("link", { name: "View all notifications" }).press("Enter");
      await expect(page).toHaveURL("/notifications");
      await expect(page.getByRole("heading", { name: "Notifications", level: 1 })).toBeVisible();
      await expect(page.getByRole("link", { name: "View all notifications" })).toHaveCount(0);
      await capture(page, "notifications");
      const headers = { authorization: "Bearer " + key };
      const listing = await request.get(new URL("/v1/notifications", stack.api).href, { headers });
      expect(listing.status()).toBe(200);
      expect(await listing.text()).not.toContain(id);
      const denied = await request.post(new URL("/v1/notifications/mark-read", stack.api).href, {
        headers,
        data: { activityIds: [id] },
      });
      expect(denied.status()).toBe(403);
      expect(await denied.json()).toMatchObject({ code: "FORBIDDEN" });
      await page.getByRole("button", { name: "Mark 2 as read" }).press("Enter");
      await expect(badge(live)).toHaveCount(0);
      await expect(live.getByText("Read", { exact: true })).toHaveCount(3);
      await expect(badge(page)).toHaveCount(0);
      await page.getByRole("button", { name: "Unread", exact: true }).click();
      await expect(page.getByRole("heading", { name: "You’re all caught up" })).toBeVisible();
      await expect(page).toHaveURL(/view=unread/);
      expect(navigations).toEqual([]);
      await expect(bridge(foreign)).toHaveAttribute("data-last-realtime-event", "");
      await expect(badge(foreign)).toHaveCount(0);
      expect(received).toEqual([]);
      expect(errors).toEqual([]);
    } finally {
      await second.close();
      await outside.close();
    }
  },
);
