import type { MessageKey } from "@sumdoor/i18n";
import { Button } from "@sumdoor/ui/components/button";
import { getTranslations } from "next-intl/server";

import { Problem } from "../problem";
import { enabledProviders, type Provider } from "../providers";
import { safeNext } from "../safe-next";
import { continueWithProvider } from "./actions";
import { LoginForm } from "./login-form";

const PROVIDER_KEYS = {
  google: "auth.continueWithGoogle",
  apple: "auth.continueWithApple",
} as const satisfies Record<Provider, MessageKey>;

export default async function LoginPage({ searchParams }: PageProps<"/[locale]/login">) {
  const { next, error } = await searchParams;
  const target = safeNext(typeof next === "string" ? next : null);
  const t = await getTranslations();
  return (
    <main className="mx-auto flex min-h-screen max-w-sheet flex-col justify-center px-4 py-8 md:px-6">
      <div className="space-y-6 rounded-md border border-border bg-card p-6">
        <div className="space-y-1">
          <h1 className="text-xl font-semibold tracking-tight">{t("auth.signInHeading")}</h1>
          <p className="text-sm text-muted-foreground">{t("auth.signInSubtitle")}</p>
        </div>
        <Problem
          id="provider-problem"
          problem={error === "provider_failed" ? "provider_failed" : null}
        />
        <LoginForm next={target} />
        {enabledProviders().map((provider) => (
          <form key={provider} action={continueWithProvider}>
            <input type="hidden" name="provider" value={provider} />
            <input type="hidden" name="next" value={target} />
            <Button type="submit" variant="outline" className="w-full">
              {t(PROVIDER_KEYS[provider])}
            </Button>
          </form>
        ))}
      </div>
    </main>
  );
}
