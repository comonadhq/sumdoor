import { Wordmark } from "@sumdoor/ui/brand";

import { CookielessNotice } from "./analytics/cookieless-notice";
import { safeAppUrl } from "./analytics/posthog-config";

export function SiteFooter() {
  const appUrl = safeAppUrl(process.env.NEXT_PUBLIC_APP_URL);
  return (
    <footer className="border-t border-border bg-background">
      <div className="mx-auto flex max-w-5xl flex-col gap-3 px-4 py-8 text-xs text-muted-foreground md:px-6">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-center gap-4">
            <Wordmark />
            <span className="font-mono text-xs text-muted-foreground">sumdoor.com</span>
            <a
              href={appUrl}
              className="text-xs text-muted-foreground underline decoration-1 decoration-input underline-offset-3 hover:text-foreground hover:decoration-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
            >
              Beta sign-in
            </a>
          </div>
          <p>Comonad Limited · Private beta in development</p>
        </div>
        <CookielessNotice />
      </div>
    </footer>
  );
}
