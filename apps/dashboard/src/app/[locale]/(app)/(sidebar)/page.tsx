import { getTranslations } from "next-intl/server";
import { SignedInEmail } from "../signed-in-email";

export default async function HomePage() {
  const t = await getTranslations();
  return (
    <div className="space-y-4">
      <h1 className="text-xl font-semibold tracking-tight">{t("common.appTitle")}</h1>
      <p className="text-sm text-muted-foreground">{t("shell.home.placeholder")}</p>
      <SignedInEmail />
    </div>
  );
}
