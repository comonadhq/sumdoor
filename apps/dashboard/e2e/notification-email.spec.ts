import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { join } from "node:path";

import { expect } from "@playwright/test";
import { z } from "zod";

import { lane, REPO_ROOT } from "./lane";
import { runPsql, signInWithLink, test } from "./sign-in";

const stack = lane();
const sql = (statement: string) => runPsql(stack.dbUrl, statement);
const Message = z.object({
  ID: z.string(),
  Subject: z.string(),
  Created: z.iso.datetime({ offset: true }),
});
async function messages(email: string, since: number) {
  const url = new URL("/api/v1/search", stack.mailpit);
  url.searchParams.set("query", `to:${email}`);
  const result = z.object({ messages: z.array(Message) }).parse(await (await fetch(url)).json());
  return result.messages.filter((message) => Date.parse(message.Created) >= since);
}

function dispatch(spaceId: string, ...ids: string[]) {
  execFileSync("bun", ["src/services/notifications/__tests__/mailpit.ts", spaceId, ...ids], {
    cwd: join(REPO_ROOT, "apps/api"),
    stdio: ["ignore", "pipe", "pipe"],
  });
}

test.use({ trace: "off" });

test(
  "[control:B16B-MAILPIT] core notices survive replay and service email supports one-click and keyboard Undo",
  { tag: "@lane:b" },
  async ({ page, mintedUser, request }) => {
    test.setTimeout(90000);
    const spaceId = z
      .uuid()
      .parse(
        sql(
          `update public.spaces set settings='{"notifications":{"quiet_hours":false}}' where owner_id='${mintedUser.id}' returning id`,
        ),
      );
    const jobId = randomUUID();
    const keyId = randomUUID();
    const clientId = randomUUID();
    const start = Date.now();
    dispatch(spaceId, jobId, keyId, clientId);
    dispatch(spaceId, jobId, keyId, clientId);
    const counts = () =>
      sql(`select a.type,a.band,count(*),count(d.id) from public.activities a left join public.notification_deliveries d
    on d.activity_id=a.id and d.channel='email' and d.status='sent' and d.provider_message_id is not null
    where a.space_id='${spaceId}' and a.type in ('export_completed','api_key_created','oauth_client_authorised')
    group by a.type,a.band order by a.type,a.band`);
    const expected = [
      "api_key_created|audit|1|0",
      "api_key_created|notify|1|1",
      "export_completed|notify|1|1",
      "oauth_client_authorised|audit|1|0",
      "oauth_client_authorised|notify|1|1",
    ].join("\n");
    expect(counts()).toBe(expected);
    const mail = () => messages(mintedUser.email, start);
    await expect.poll(async () => (await mail()).length).toBe(3);
    const sent = await mail();
    expect(sent.map((m) => m.Subject).sort()).toEqual([
      "A new API key was created",
      "An app was authorised",
      "Your export is ready",
    ]);
    let unsubscribe: URL | undefined;
    for (const message of sent) {
      const url = new URL(`/api/v1/message/${message.ID}`, stack.mailpit);
      const headers = z
        .record(z.string(), z.array(z.string()))
        .parse(await (await fetch(url.href + "/headers")).json());
      const list = headers["List-Unsubscribe"];
      const post = headers["List-Unsubscribe-Post"];
      if (message.Subject !== "Your export is ready") {
        expect(list).toBeUndefined();
        expect(post).toBeUndefined();
        continue;
      }
      expect(post).toEqual(["List-Unsubscribe=One-Click"]);
      const value = z
        .string()
        .regex(/^<.+>$/)
        .parse(list?.[0]);
      unsubscribe = new URL(value.slice(1, -1));
      expect(unsubscribe.origin).toBe(stack.api.origin);
      expect(unsubscribe.pathname).toBe("/email/unsubscribe");
      const body = z
        .object({ Text: z.string(), HTML: z.string() })
        .parse(await (await fetch(url)).json());
      const link = new URL(`/transactions?sheet=export&id=${jobId}`, stack.dashboard);
      expect(body.Text).toContain(link.href);
      expect(body.HTML).toContain(link.href.replaceAll("&", "&amp;"));
      await signInWithLink(stack, page, mintedUser.email);
      await page.goto(link.href);
      await expect(page.locator('[data-slot="export-sheet"]')).toBeVisible();
    }
    if (!unsubscribe) throw new Error("Missing export notice");
    const result = await request.post(unsubscribe.href, {
      form: { "List-Unsubscribe": "One-Click" },
      maxRedirects: 0,
    });
    expect(result.status()).toBe(200);
    const override = () =>
      sql(
        `select enabled from public.notification_settings where space_id='${spaceId}' and type='export_completed' and channel='email'`,
      );
    expect(override()).toBe("f");
    const offJobId = randomUUID();
    dispatch(spaceId, offJobId);
    expect(
      sql(
        `select count(*) from public.notification_deliveries d join public.activities a on d.activity_id=a.id where a.space_id='${spaceId}' and a.dedup_key='${offJobId}'`,
      ),
    ).toBe("0");
    expect(counts()).toBe(
      expected.replace("export_completed|notify|1|1", "export_completed|notify|2|1"),
    );
    expect(await mail()).toHaveLength(3);
    await page.goto(unsubscribe.href);
    expect(override()).toBe("f");
    await page.keyboard.press("Tab");
    await page.keyboard.press("Tab");
    await expect(page.getByRole("button", { name: "Undo" })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.getByText("Your usual email settings have been restored.")).toBeVisible();
    expect(override()).toBe("");
  },
);
