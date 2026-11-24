import { getTranslations } from "next-intl/server";
import { safeNext } from "../safe-next";
import { signInEmail } from "../sign-in-email";
import { CodeForm, LinkForm } from "./verify-forms";

export default async function VerifyPage({ searchParams }: PageProps<"/[locale]/verify">) {
  const { next, token_hash: tokenHash, mfa } = await searchParams;
  const t = await getTranslations("auth");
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
  return (
    <main className="mx-auto flex min-h-screen max-w-sheet flex-col justify-center px-4 py-8 md:px-6">
      <div className="space-y-6 rounded-md border border-border bg-card p-6">
        <div className="space-y-1">
          <h1 className="text-xl font-semibold tracking-tight">{t("enterYourCode")}</h1>
          {mfa === "1" ? <p className="text-sm text-muted-foreground">{t("mfaNotice")}</p> : null}
        </div>
        <CodeForm
          email={await signInEmail()}
          next={safeNext(typeof next === "string" ? next : null)}
        />
      </div>
    </main>
  );
}
