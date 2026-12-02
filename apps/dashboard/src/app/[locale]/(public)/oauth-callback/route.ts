import { createServerSupabase } from "@sumdoor/supabase/clients/server";
import { redirect } from "next/navigation";
import type { NextRequest } from "next/server";

import { providerFailedPath } from "../providers";
import { safeNext } from "../safe-next";

export async function GET(request: NextRequest): Promise<never> {
  const params = request.nextUrl.searchParams;
  const code = params.get("code");
  const next = params.get("next");
  if (code === null) redirect(providerFailedPath(next));
  const supabase = await createServerSupabase("read-write");
  const { error } = await supabase.auth.exchangeCodeForSession(code);
  redirect(error === null ? safeNext(next) : providerFailedPath(next));
}
