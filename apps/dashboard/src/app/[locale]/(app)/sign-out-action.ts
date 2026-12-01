"use server";

import { createServerSupabase } from "@sumdoor/supabase/clients/server";
import { redirect } from "next/navigation";

export async function signOutAction(): Promise<never> {
  const supabase = await createServerSupabase("read-write");
  await supabase.auth.signOut();
  redirect("/login");
}
