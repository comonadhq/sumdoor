import { createServerTranslator } from "@sumdoor/i18n";
import { refreshSession } from "@sumdoor/supabase/clients/proxy";
import { type NextRequest, NextResponse } from "next/server";

import { authOutcome } from "./app/[locale]/(public)/auth-outcome";
import { removeSheetParams } from "./lib/search-params/sheet-url";
import { LOCALE } from "./locale";

const tAuth = createServerTranslator({ locale: LOCALE, namespace: "auth" });

const PUBLIC_PAGES: ReadonlySet<string> = new Set(["login", "verify", "oauth-callback"]);

export type ProxyRoute =
  | { readonly kind: "pass" }
  | { readonly kind: "rewrite"; readonly pathname: string }
  | { readonly kind: "sign-in"; readonly next: string }
  | { readonly kind: "mfa"; readonly next: string };

type RequestPath = { readonly pathname: string; readonly search: string };

export function proxyRoute(url: RequestPath, isSignedIn: boolean, needsMfa = false): ProxyRoute {
  const [, first = "", second = ""] = url.pathname.split("/");
  const isPrefixed = first === LOCALE;
  const page = isPrefixed ? second : first;
  if (!isSignedIn && !PUBLIC_PAGES.has(page)) {
    return { kind: "sign-in", next: `${url.pathname}${url.search}` };
  }
  if (isSignedIn && needsMfa && !PUBLIC_PAGES.has(page)) {
    return { kind: "mfa", next: `${url.pathname}${url.search}` };
  }
  if (first === "relay") return { kind: "pass" };
  if (isPrefixed) return { kind: "pass" };
  return {
    kind: "rewrite",
    pathname: url.pathname === "/" ? `/${LOCALE}` : `/${LOCALE}${url.pathname}`,
  };
}

function forwardedPathHeaders(request: NextRequest): Headers {
  const headers = new Headers(request.headers);
  const rawPathname = request.nextUrl.pathname;
  const strippedPathname =
    rawPathname === `/${LOCALE}`
      ? "/"
      : rawPathname.startsWith(`/${LOCALE}/`)
        ? rawPathname.slice(LOCALE.length + 1)
        : rawPathname;
  headers.set("x-sumdoor-pathname", `${strippedPathname}${request.nextUrl.search}`);
  return headers;
}

function routeResponse(route: ProxyRoute, request: NextRequest): NextResponse {
  switch (route.kind) {
    case "pass":
      return NextResponse.next({ request: { headers: forwardedPathHeaders(request) } });
    case "rewrite": {
      const target = request.nextUrl.clone();
      target.pathname = route.pathname;
      // Keep one server route for the sheet and its opener so closing after reload stays in place.
      // The browser keeps the full URL for nuqs.
      if (request.nextUrl.pathname === "/accounts" || request.nextUrl.pathname === "/flow") {
        removeSheetParams(target.searchParams);
      }
      return NextResponse.rewrite(target, { request: { headers: forwardedPathHeaders(request) } });
    }
    case "sign-in": {
      const target = request.nextUrl.clone();
      target.pathname = "/login";
      target.search = new URLSearchParams({ next: route.next }).toString();
      return NextResponse.redirect(target);
    }
    case "mfa": {
      const target = request.nextUrl.clone();
      target.pathname = "/verify";
      target.search = new URLSearchParams({ mfa: "1", next: route.next }).toString();
      return NextResponse.redirect(target);
    }
  }
}

export async function proxy(request: NextRequest): Promise<NextResponse> {
  const session = await refreshSession(request);
  const route = proxyRoute(request.nextUrl, session.isSignedIn, session.needsMfa);
  const isUnavailable = authOutcome(session.error) === "unavailable";
  const respond = (forwarded: NextRequest) =>
    isUnavailable && route.kind === "sign-in"
      ? new NextResponse(tAuth("problems.unavailable"), { status: 503 })
      : routeResponse(route, forwarded);
  return isUnavailable && session.removesSession ? respond(request) : session.apply(respond);
}

// Source: AGENTS.md §9 (exact-path public asset exemptions only, never a prefix).
export const config = {
  matcher: [
    "/((?!_next/|opengraph-image$|icon$|favicon\\.ico$|icon\\.svg$|icon-dark\\.svg$|apple-icon\\.png$|brand/mark\\.svg$|brand/mark-dark\\.svg$|brand/wordmark\\.svg$|brand/icon-192\\.png$|brand/icon-512\\.png$|brand/email-mark-1x\\.png$|brand/email-mark-2x\\.png$).*)",
  ],
};
