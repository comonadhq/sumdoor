import "@sumdoor/ui/globals.css";
import { GeistMono } from "geist/font/mono";
import { GeistSans } from "geist/font/sans";
import type { Metadata } from "next";
import { ThemeProvider } from "next-themes";
import type { ReactNode } from "react";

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
  return (
    <html
      lang="en-GB"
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
          <WebsitePostHogProvider />
          <SiteHeader />
          <div className="flex-1">{children}</div>
          <SiteFooter />
        </ThemeProvider>
      </body>
    </html>
  );
}
