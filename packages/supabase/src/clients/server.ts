import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";
import type { Database } from "../types/db.generated";
import { supabaseEnv } from "./env";

export type CookieAccess = "read-only" | "read-write";

export async function createServerSupabase(access: CookieAccess) {
  const store = await cookies();
  const env = supabaseEnv();
  return createServerClient<Database>(
    env.NEXT_PUBLIC_SUPABASE_URL,
    env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
    {
      cookies: {
        getAll: () => store.getAll(),
        setAll: (writes) => {
          // Next throws on a cookie write during a Server Component render.
          // The dashboard's proxy.ts refreshes the session before the render.
          if (access === "read-only") return;
          for (const { name, value, options } of writes) store.set(name, value, options);
        },
      },
    },
  );
}
