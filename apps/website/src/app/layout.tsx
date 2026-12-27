import "@sumdoor/ui/globals.css";
import { SOURCE_LOCALE } from "@sumdoor/i18n/locales";
import { GeistMono } from "geist/font/mono";
import { GeistSans } from "geist/font/sans";
import type { Metadata } from "next";
import { ThemeProvider } from "next-themes";
import Script from "next/script";
import type { ReactNode } from "react";

import {
  plausibleExcludeBootstrap,
  websitePlausibleScript,
} from "../components/analytics/plausible-config";
import { WebsitePlausibleExclude } from "../components/analytics/plausible-exclude";
import { OPT_OUT_STORAGE_KEY } from "../components/analytics/posthog-config";
import { WebsitePostHogProvider } from "../components/analytics/posthog-provider";
import { SiteFooter } from "../components/footer";
import { SiteHeader } from "../components/header";

export const metadata: Metadata = {
  metadataBase: new URL("https://sumdoor.com"),
  title: "Sumdoor — Agent-first personal finance",
  description:
    "Coming soon. An agent-first, multi-currency personal finance system across dashboard, REST API, MCP and CLI.",
  openGraph: {
    title: "Sumdoor — Agent-first personal finance",
    description:
      "Coming soon. An agent-first, multi-currency personal finance system across dashboard, REST API, MCP and CLI.",
    url: "https://sumdoor.com",
    siteName: "Sumdoor",
    type: "website",
  },
  twitter: {
    card: "summary",
    title: "Sumdoor — Agent-first personal finance",
    description:
      "Coming soon. An agent-first, multi-currency personal finance system across dashboard, REST API, MCP and CLI.",
  },
  icons: {
    icon: [
      { url: "/icon.svg", type: "image/svg+xml", media: "(prefers-color-scheme: light)" },
      { url: "/icon-dark.svg", type: "image/svg+xml", media: "(prefers-color-scheme: dark)" },
      { url: "/favicon.ico", sizes: "16x16 32x32" },
    ],
    apple: [{ url: "/apple-icon.png", sizes: "180x180", type: "image/png" }],
  },
};

export default function RootLayout({ children }: { readonly children: ReactNode }) {
  const plausible = websitePlausibleScript({ VERCEL_ENV: process.env.VERCEL_ENV });
  return (
    <html
      lang={SOURCE_LOCALE}
      className={`${GeistSans.variable} ${GeistMono.variable}`}
      suppressHydrationWarning
    >
      <body className="flex min-h-screen flex-col bg-background text-foreground">
        <ThemeProvider
          attribute="class"
          defaultTheme="system"
          enableSystem
          disableTransitionOnChange
        >
          {plausible ? (
            <>
              <Script id="plausible-exclude" strategy="beforeInteractive">
                {plausibleExcludeBootstrap(OPT_OUT_STORAGE_KEY)}
              </Script>
              <WebsitePlausibleExclude />
              <Script
                id="plausible"
                src={plausible.src}
                strategy={plausible.strategy}
                data-domain={plausible.domain}
                data-api={plausible.api}
              />
            </>
          ) : null}
          <WebsitePostHogProvider />
          <SiteHeader />
          <div className="flex-1">{children}</div>
          <SiteFooter />
        </ThemeProvider>
      </body>
    </html>
  );
}
