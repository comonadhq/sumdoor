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
  readonly needsMfa: boolean;
  readonly error: AuthError | null;
  readonly removesSession: boolean;
  readonly apply: (respond: (request: NextRequest) => NextResponse) => NextResponse;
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
          writes.push(...cookies);
          for (const [name, value] of Object.entries(cacheHeaders)) headers.set(name, value);
        },
      },
    },
  );
  const { data, error } = await supabase.auth.getClaims();
  let needsMfa = false;
  if (data !== null && data.claims.aal !== "aal2") {
    const assurance = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
    if (
      assurance.error === null &&
      assurance.data.currentLevel === "aal1" &&
      assurance.data.nextLevel === "aal2"
    ) {
      needsMfa = true;
    }
  }
  return {
    isSignedIn: data !== null,
    needsMfa,
    error,
    removesSession: writes.length > 0 && writes.every(({ value }) => value === ""),
    apply: (respond) => {
      for (const { name, value } of writes) request.cookies.set(name, value);
      const response = respond(request);
      for (const { name, value, options } of writes) response.cookies.set(name, value, options);
      headers.forEach((value, name) => {
        response.headers.set(name, value);
      });
      return response;
    },
  };
}
