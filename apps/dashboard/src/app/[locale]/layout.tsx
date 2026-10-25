import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { LOCALE } from "../../locale";

export const metadata: Metadata = {
  title: "Nech",
  description: "Your accounts, transactions and budgets in one place.",
};

export default async function LocaleLayout({ children, params }: LayoutProps<"/[locale]">) {
  const { locale } = await params;
  if (locale !== LOCALE) notFound();
  return (
    <html lang={LOCALE}>
      <body>{children}</body>
    </html>
  );
}
