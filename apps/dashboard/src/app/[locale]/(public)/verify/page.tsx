import { createServerSupabase } from "@sumdoor/supabase/clients/server";
import { getTranslations } from "next-intl/server";
import { redirect } from "next/navigation";

import { safeNext } from "../safe-next";
import { signInEmail } from "../sign-in-email";
import { CodeForm, LinkForm, MfaForm } from "./verify-forms";

export default async function VerifyPage({ searchParams }: PageProps<"/[locale]/verify">) {
  const { next, token_hash: tokenHash, mfa } = await searchParams;
  const t = await getTranslations("auth");
  const resolvedNext = safeNext(typeof next === "string" ? next : null);

  if (typeof tokenHash === "string") {
    return (
      <main className="mx-auto flex min-h-screen max-w-sheet flex-col justify-center px-4 py-8 md:px-6">
        <div className="space-y-6 rounded-md border border-border bg-card p-6">
          <h1 className="text-xl font-semibold tracking-tight">{t("signInHeading")}</h1>
          <LinkForm tokenHash={tokenHash} />
        </div>
      </main>
    );
  }

  if (mfa === "1") {
    const supabase = await createServerSupabase("read-only");
    const { data } = await supabase.auth.getClaims();
    if (data === null) {
      redirect(`/login?${new URLSearchParams({ next: resolvedNext })}`);
    }
    return (
      <main className="mx-auto flex min-h-screen max-w-sheet flex-col justify-center px-4 py-8 md:px-6">
        <div className="space-y-6 rounded-md border border-border bg-card p-6">
          <h1 className="text-xl font-semibold tracking-tight">{t("mfaHeading")}</h1>
          <MfaForm next={resolvedNext} />
        </div>
      </main>
    );
  }

  return (
    <main className="mx-auto flex min-h-screen max-w-sheet flex-col justify-center px-4 py-8 md:px-6">
      <div className="space-y-6 rounded-md border border-border bg-card p-6">
        <h1 className="text-xl font-semibold tracking-tight">{t("enterYourCode")}</h1>
        <CodeForm email={await signInEmail()} next={resolvedNext} />
      </div>
    </main>
  );
}
