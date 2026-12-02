import { createBrowserClient } from "@supabase/ssr";

import type { Database } from "../types/db.generated";
import { supabaseEnv } from "./env";

export function createBrowserSupabase() {
  const env = supabaseEnv();
  return createBrowserClient<Database>(
    env.NEXT_PUBLIC_SUPABASE_URL,
    env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
  );
}
