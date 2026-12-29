import { randomUUID } from "node:crypto";

import { expect, type Page } from "@playwright/test";
import type { Smoke, User } from "@sumdoor/e2e/sankey";
import { SOURCE_LOCALE } from "@sumdoor/i18n/locales";
import { z } from "zod";

import { lane } from "../lane";
import { HOME_TEXT, runPsql } from "../sign-in";

const stack = lane();
const db = new URL(stack.dbUrl);
const id = (value: string) => z.uuid().parse(value);
const sql = (statement: string) => runPsql(stack.dbUrl, statement);

async function admin(path: string, method: "DELETE" | "POST", body?: string) {
  const response = await fetch(new URL(path, stack.supabase), {
    method,
    headers: { apikey: stack.secretKey, "Content-Type": "application/json" },
    ...(body ? { body } : {}),
  });
  if (!response.ok) throw new Error("Fixture request failed with status " + response.status);
  return response;
}

export const spaces = {
  async createUser() {
    if (
      db.hostname !== "127.0.0.1" ||
      db.port !== "56722" ||
      stack.supabase.origin !== "http://127.0.0.1:56721" ||
      stack.api.port !== "3512" ||
      stack.dashboard.port !== "3511" ||
      stack.mailpit.port !== "56724"
    )
      throw new Error("CSV smoke requires local lane a");
    const email = "flow-" + randomUUID() + "@sumdoor.localhost";
    const response = await admin(
      "/auth/v1/admin/users",
      "POST",
      JSON.stringify({ email, email_confirm: true }),
    );
    return z.object({ id: z.uuid(), email: z.literal(email) }).parse(await response.json());
  },
  async prepare(user: User) {
    const owner = id(user.id);
    return id(
      sql(`begin;
      update public.users set onboarded_at=now(), locale='${SOURCE_LOCALE}', timezone='Etc/UTC' where id='${owner}';
      with owned as (
        update public.spaces set base_currency='EUR',home_country='IE' where owner_id='${owner}' returning id
      )
      insert into public.accounts(space_id,name,kind,classification,currency,manual)
        select id,'Studio','checking','asset','EUR',true from owned returning space_id;
      commit;`),
    );
  },
  async clearVault(space: string) {
    const prefix = id(space) + "/imports/";
    const paths = () =>
      sql(`select name from storage.objects where bucket_id='vault' and name like '${prefix}%'`);
    for (const path of paths().split("\n").filter(Boolean)) {
      const batch = id(path.slice(prefix.length).replace(/\.csv$/, ""));
      expect(path).toBe(prefix + batch + ".csv");
      await admin("/storage/v1/object/vault", "DELETE", JSON.stringify({ prefixes: [path] }));
    }
    expect(paths()).toBe("");
  },
  async deleteUser(user: User) {
    await admin("/auth/v1/admin/users/" + id(user.id), "DELETE");
    expect(sql(`select count(*) from public.spaces where owner_id='${id(user.id)}'`)).toBe("0");
  },
};

export const snapshot: Smoke["snapshot"] = async (space, batch) =>
  JSON.parse(
    sql(`
  select json_build_object('status',b.status,'rows',(
    select json_agg(json_build_object('id',t.id,'day',t.booked_date,'amount',t.amount_minor,
       'currency',t.currency,'batch',t.import_batch_id) order by t.booked_date)
    from public.transactions t where t.space_id=b.space_id
  )) from public.import_batches b where b.space_id='${id(space)}' and b.id='${id(batch)}'`),
  );

const hits = z.object({
  messages: z.array(
    z.object({
      ID: z.string(),
      Created: z.iso.datetime({ offset: true }),
      To: z.array(z.object({ Address: z.string() })),
    }),
  ),
});

export function mailbox(page: Page) {
  return {
    async request(email: string) {
      await page.goto("/login");
      await page.getByLabel("Email address").fill(email);
      const sent = Date.now();
      await page.getByRole("button", { name: "Email me a code" }).click();
      await page.waitForURL((url) => url.pathname === "/verify");
      return sent;
    },
    async messages(email: string) {
      const search = new URL("/api/v1/search", stack.mailpit);
      search.searchParams.set("query", `to:"${email}"`);
      const result = hits.parse(await (await fetch(search)).json());
      return result.messages.flatMap(({ ID, Created, To }) =>
        To.map(({ Address }) => ({
          id: ID,
          recipient: Address,
          created: Date.parse(Created),
        })),
      );
    },
    async exchange(messageId: string) {
      const url = new URL("/api/v1/message/" + encodeURIComponent(messageId), stack.mailpit);
      const message = z.object({ HTML: z.string() }).safeParse(await (await fetch(url)).json());
      const code = message.success && />\s*(\d{6,8})\s*</.exec(message.data.HTML)?.[1];
      if (!code) throw new Error("Missing sign-in code");
      try {
        await page.getByLabel("Code", { exact: true }).fill(code);
      } catch {
        throw new Error("Could not enter sign-in code");
      }
      await page.getByRole("button", { name: "Sign in", exact: true }).click();
      await expect(page.getByText(HOME_TEXT)).toBeVisible();
    },
  };
}
