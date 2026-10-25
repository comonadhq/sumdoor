import { type CookieOptions, createServerClient } from "@supabase/ssr";
import type { AuthError } from "@supabase/supabase-js";
import type { NextRequest, NextResponse } from "next/server";
import type { Database } from "../types/db.generated";
import { supabaseEnv } from "./env";

type CookieWrite = {
  readonly name: string;
  readonly value: string;
  readonly options: CookieOptions;
};

export type RefreshedSession = {
  readonly isSignedIn: boolean;
  readonly error: AuthError | null;
  readonly apply: (response: NextResponse) => NextResponse;
};

export async function refreshSession(request: NextRequest): Promise<RefreshedSession> {
  const writes: CookieWrite[] = [];
  const headers = new Headers();
  const env = supabaseEnv();
  const supabase = createServerClient<Database>(
    env.NEXT_PUBLIC_SUPABASE_URL,
    env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
    {
      cookies: {
        getAll: () => request.cookies.getAll(),
        setAll: (cookies, cacheHeaders) => {
          for (const cookie of cookies) {
            request.cookies.set(cookie.name, cookie.value);
            writes.push(cookie);
          }
          for (const [name, value] of Object.entries(cacheHeaders)) headers.set(name, value);
        },
      },
    },
  );
  const { data, error } = await supabase.auth.getClaims();
  return {
    isSignedIn: data !== null,
    error,
    apply: (response) => {
      for (const { name, value, options } of writes) response.cookies.set(name, value, options);
      headers.forEach((value, name) => {
        response.headers.set(name, value);
      });
      return response;
    },
  };
}
