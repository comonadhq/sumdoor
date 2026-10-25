import { createServerSupabase } from "@nech/supabase/clients/server";
import { redirect } from "next/navigation";
import type { NextRequest } from "next/server";
import { safeNext } from "../safe-next";

export async function GET(request: NextRequest): Promise<never> {
  const params = request.nextUrl.searchParams;
  const code = params.get("code");
  if (code === null) redirect("/login?error=provider_failed");
  const supabase = await createServerSupabase("read-write");
  const { error } = await supabase.auth.exchangeCodeForSession(code);
  redirect(error === null ? safeNext(params.get("next")) : "/login?error=provider_failed");
}
