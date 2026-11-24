import { createServerSupabase } from "@nech/supabase/clients/server";
import { redirect } from "next/navigation";
import { z } from "zod";
import { apiUrl } from "../../../../../components/oauth/api-url";
import { ConsentError } from "../../../../../components/oauth/consent-error";
import { ConsentForm } from "../../../../../components/oauth/consent-form";
import {
  AUTHORIZATION_PREVIEW,
  isValidRedirectUri,
  parseAuthorizeSearchParams,
} from "../../../../../components/oauth/consent-model";

const API_ERROR = z.object({
  error: z.string().optional(),
  error_description: z.string().optional(),
});

export default async function OAuthAuthorizePage({
  searchParams,
}: PageProps<"/[locale]/oauth/authorize">) {
  const resolvedParams = await searchParams;
  const query = parseAuthorizeSearchParams(resolvedParams);
  const queryString = query.toString();

  const supabase = await createServerSupabase("read-only");
  const { data } = await supabase.auth.getSession();
  if (data.session?.access_token === undefined) {
    const nextPath = queryString === "" ? "/oauth/authorize" : `/oauth/authorize?${queryString}`;
    redirect(`/login?${new URLSearchParams({ next: nextPath })}`);
  }

  let response: Response;
  try {
    response = await fetch(`${apiUrl()}/oauth/authorize?${queryString}`, {
      cache: "no-store",
    });
  } catch {
    return (
      <ConsentError
        title="Authorization unavailable"
        detail="Nech could not verify this request right now. Try again in a moment."
      />
    );
  }

  const rawBody: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const err = API_ERROR.safeParse(rawBody);
    const detail =
      err.success && err.data.error_description !== undefined
        ? err.data.error_description
        : "This authorization request is invalid or uses an unregistered client.";
    return <ConsentError title="Invalid authorization request" detail={detail} />;
  }

  const parsed = AUTHORIZATION_PREVIEW.safeParse(rawBody);
  if (!parsed.success || !isValidRedirectUri(parsed.data.client.redirectUri)) {
    return (
      <ConsentError
        title="Invalid authorization request"
        detail="The client redirect address is not permitted."
      />
    );
  }

  const scopeQuery = query.get("scope") ?? parsed.data.requestedScopes.join(" ");
  return (
    <ConsentForm
      key={`${parsed.data.client.clientId}:${scopeQuery}`}
      preview={parsed.data}
      scopeQuery={scopeQuery}
    />
  );
}
