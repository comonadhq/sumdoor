import { createServerSupabase } from "@sumdoor/supabase/clients/server";
import { getTranslations } from "next-intl/server";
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
import { requireOnboarded } from "../../../../../lib/onboarding/require-onboarded";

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
  const nextPath = queryString === "" ? "/oauth/authorize" : `/oauth/authorize?${queryString}`;
  if (data.session?.access_token === undefined) {
    redirect(`/login?${new URLSearchParams({ next: nextPath })}`);
  }
  await requireOnboarded(nextPath);

  const t = await getTranslations("auth");

  let response: Response;
  try {
    response = await fetch(`${apiUrl()}/oauth/authorize?${queryString}`, {
      cache: "no-store",
    });
  } catch {
    return (
      <ConsentError title={t("oauth.unavailableTitle")} detail={t("oauth.unavailableDetail")} />
    );
  }

  const rawBody: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const err = API_ERROR.safeParse(rawBody);
    const detail =
      err.success && err.data.error_description !== undefined
        ? err.data.error_description
        : t("oauth.invalidRequestDetail");
    return <ConsentError title={t("oauth.invalidRequestTitle")} detail={detail} />;
  }

  const parsed = AUTHORIZATION_PREVIEW.safeParse(rawBody);
  if (!parsed.success || !isValidRedirectUri(parsed.data.client.redirectUri)) {
    return (
      <ConsentError
        title={t("oauth.invalidRequestTitle")}
        detail={t("oauth.invalidRedirectDetail")}
      />
    );
  }

  const scopeQuery = query.get("scope") ?? parsed.data.requestedScopes.join(" ");
  return <ConsentForm key={queryString} preview={parsed.data} scopeQuery={scopeQuery} />;
}
