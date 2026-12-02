"use server";

import { createServerTranslator } from "@sumdoor/i18n";
import { createServerSupabase } from "@sumdoor/supabase/clients/server";
import { z } from "zod";

import { apiUrl } from "../../../../../components/oauth/api-url";
import {
  isValidRedirectTarget,
  matchesSubmittedRedirect,
} from "../../../../../components/oauth/consent-model";
import { LOCALE } from "../../../../../locale";

export type ConsentActionState =
  | { readonly kind: "idle" }
  | { readonly kind: "redirect"; readonly redirectUrl: string }
  | { readonly kind: "error"; readonly code: string; readonly message: string };

const tAuth = createServerTranslator({ locale: LOCALE, namespace: "auth" });

const REDIRECT_RESPONSE = z.object({ redirectUrl: z.string().min(1) });
const API_CONFLICT = z.object({ code: z.string().optional(), reason: z.string().optional() });
const OAUTH_ERROR = z.object({
  error: z.string().optional(),
  error_description: z.string().optional(),
});

function field(form: FormData, key: string): string {
  const value = form.get(key);
  return typeof value === "string" ? value : "";
}

function listField(form: FormData, key: string): string[] {
  return form
    .getAll(key)
    .filter((value): value is string => typeof value === "string" && value !== "");
}

export async function submitConsentDecision(
  _previous: ConsentActionState,
  form: FormData,
): Promise<ConsentActionState> {
  const decision = field(form, "decision");
  if (decision !== "allow" && decision !== "deny") {
    return {
      kind: "error",
      code: "invalid_request",
      message: tAuth("oauth.errors.chooseDecision"),
    };
  }

  const grantedScopes = listField(form, "granted_scope");
  if (decision === "allow" && grantedScopes.length === 0) {
    return {
      kind: "error",
      code: "invalid_scope",
      message: tAuth("oauth.errors.selectPermission"),
    };
  }

  const supabase = await createServerSupabase("read-only");
  const { data } = await supabase.auth.getSession();
  const accessToken = data.session?.access_token;
  if (accessToken === undefined) {
    return {
      kind: "error",
      code: "unauthorized",
      message: tAuth("oauth.errors.sessionExpired"),
    };
  }

  const resourceRaw = field(form, "resource");
  const payload = {
    client_id: field(form, "client_id"),
    redirect_uri: field(form, "redirect_uri"),
    scope: field(form, "scope") || undefined,
    state: field(form, "state"),
    code_challenge: field(form, "code_challenge"),
    code_challenge_method: field(form, "code_challenge_method"),
    resource: resourceRaw === "" ? null : resourceRaw,
    decision,
    ...(decision === "allow" ? { granted_scopes: grantedScopes } : {}),
  };

  let response: Response;
  try {
    response = await fetch(`${apiUrl()}/oauth/authorize`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${accessToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(payload),
      cache: "no-store",
    });
  } catch {
    return {
      kind: "error",
      code: "unavailable",
      message: tAuth("oauth.errors.serverUnreachable"),
    };
  }

  const rawBody: unknown = await response.json().catch(() => null);
  if (response.status === 200) {
    const parsed = REDIRECT_RESPONSE.safeParse(rawBody);
    if (
      !parsed.success ||
      !isValidRedirectTarget(parsed.data.redirectUrl) ||
      !matchesSubmittedRedirect(parsed.data.redirectUrl, payload.redirect_uri)
    ) {
      return {
        kind: "error",
        code: "invalid_redirect",
        message: tAuth("oauth.errors.redirectNotPermitted"),
      };
    }
    return { kind: "redirect", redirectUrl: parsed.data.redirectUrl };
  }

  if (response.status === 401) {
    return {
      kind: "error",
      code: "unauthorized",
      message: tAuth("oauth.errors.sessionExpired"),
    };
  }

  if (response.status === 409) {
    const conflict = API_CONFLICT.safeParse(rawBody);
    if (conflict.success && conflict.data.reason === "onboarding_incomplete") {
      return {
        kind: "error",
        code: "onboarding_incomplete",
        message: tAuth("oauth.errors.onboardingIncomplete"),
      };
    }
  }

  const oauthError = OAUTH_ERROR.safeParse(rawBody);
  return {
    kind: "error",
    code: oauthError.success ? (oauthError.data.error ?? "request_failed") : "request_failed",
    message:
      oauthError.success && oauthError.data.error_description !== undefined
        ? oauthError.data.error_description
        : tAuth("oauth.errors.requestFailed"),
  };
}
