import { refreshSession } from "@nech/supabase/clients/proxy";
import { type NextRequest, NextResponse } from "next/server";
import { authOutcome } from "./app/[locale]/(public)/auth-outcome";
import { PROBLEM_TEXT } from "./app/[locale]/(public)/problem";
import { LOCALE } from "./locale";

const PUBLIC_PAGES: ReadonlySet<string> = new Set(["login", "verify", "oauth-callback"]);

export type ProxyRoute =
  | { readonly kind: "pass" }
  | { readonly kind: "rewrite"; readonly pathname: string }
  | { readonly kind: "sign-in"; readonly next: string };

type RequestPath = { readonly pathname: string; readonly search: string };

export function proxyRoute(url: RequestPath, isSignedIn: boolean): ProxyRoute {
  const [, first = "", second = ""] = url.pathname.split("/");
  const isPrefixed = first === LOCALE;
  if (!isSignedIn && !PUBLIC_PAGES.has(isPrefixed ? second : first)) {
    return { kind: "sign-in", next: `${url.pathname}${url.search}` };
  }
  if (isPrefixed) return { kind: "pass" };
  return {
    kind: "rewrite",
    pathname: url.pathname === "/" ? `/${LOCALE}` : `/${LOCALE}${url.pathname}`,
  };
}

export async function proxy(request: NextRequest): Promise<NextResponse> {
  const session = await refreshSession(request);
  const route = proxyRoute(request.nextUrl, session.isSignedIn);
  switch (route.kind) {
    case "pass":
      return session.apply(NextResponse.next({ request }));
    case "rewrite": {
      const target = request.nextUrl.clone();
      target.pathname = route.pathname;
      return session.apply(NextResponse.rewrite(target, { request }));
    }
    case "sign-in": {
      if (authOutcome(session.error) === "unavailable") {
        return session.apply(new NextResponse(PROBLEM_TEXT.unavailable, { status: 503 }));
      }
      const target = request.nextUrl.clone();
      target.pathname = "/login";
      target.search = new URLSearchParams({ next: route.next }).toString();
      return session.apply(NextResponse.redirect(target));
    }
  }
}

export const config = {
  matcher: ["/((?!_next/).*)"],
};
