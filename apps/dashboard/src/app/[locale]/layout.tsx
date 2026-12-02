import "@sumdoor/ui/globals.css";
import { enGB, messageStrictness, selectClientMessages } from "@sumdoor/i18n";
import { GeistMono } from "geist/font/mono";
import { GeistSans } from "geist/font/sans";
import type { Metadata } from "next";
import { ThemeProvider } from "next-themes";
import { notFound } from "next/navigation";
import { NuqsAdapter } from "nuqs/adapters/next/app";

import { DashboardPostHogProvider } from "../../components/analytics/posthog-provider";
import { I18nClientProvider } from "../../i18n/client-provider";
import { LOCALE } from "../../locale";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  metadataBase: new URL(process.env.NEXT_PUBLIC_APP_URL || "http://localhost:3501"),
  title: enGB.common.appTitle,
  description: enGB.common.appDescription,
  openGraph: {
    images: [
      {
        url: "/opengraph-image",
        width: 1200,
        height: 630,
        alt: enGB.common.appDescription,
      },
    ],
  },
  twitter: {
    card: "summary_large_image",
    images: ["/opengraph-image"],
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

export default async function LocaleLayout({ children, params }: LayoutProps<"/[locale]">) {
  const { locale } = await params;
  if (locale !== LOCALE) notFound();
  const strict = messageStrictness({ VERCEL_ENV: process.env.VERCEL_ENV });
  const clientMessages = selectClientMessages(enGB);
  return (
    <html
      lang={locale}
      data-messages={strict ? "strict" : "lenient"}
      className={`${GeistSans.variable} ${GeistMono.variable}`}
      suppressHydrationWarning
    >
      <body>
        <ThemeProvider
          attribute="class"
          defaultTheme="system"
          enableSystem
          disableTransitionOnChange
        >
          <NuqsAdapter>
            <I18nClientProvider locale={locale} messages={clientMessages} strict={strict}>
              <DashboardPostHogProvider />
              {children}
            </I18nClientProvider>
          </NuqsAdapter>
        </ThemeProvider>
      </body>
    </html>
  );
}
