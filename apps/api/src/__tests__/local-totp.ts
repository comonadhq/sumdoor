import { signInLocalFixture } from "@sumdoor/supabase/test/totp";
import { sql } from "drizzle-orm";

import { loginAs, mintUser, openDatabase } from "./harness";

type LocalSession = Awaited<ReturnType<typeof signInLocalFixture>> & { readonly id: string };

export async function withLocalTotpUser(
  role: "governance" | "user",
  run: (session: LocalSession) => Promise<void>,
) {
  const email = `totp-${crypto.randomUUID()}@sumdoor.localhost`;
  const user = await mintUser(email);
  try {
    if (role === "governance") {
      const maintenance = openDatabase(loginAs("postgres", "postgres"));
      try {
        await maintenance.execute(sql`insert into private.platform_admin (user_id, capabilities)
          values (${user.id}, array['governance'])`);
      } finally {
        await maintenance.$client.end();
      }
    }
    await run({ id: user.id, ...(await signInLocalFixture(user.id)) });
  } finally {
    await user.drop();
  }
}
