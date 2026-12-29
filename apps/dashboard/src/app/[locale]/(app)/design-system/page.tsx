import { SOURCE_LOCALE } from "@sumdoor/i18n/locales";
import owner from "@sumdoor/supabase/seed/owner-market.json" with { type: "json" };
import { Lockup, Mark, Wordmark } from "@sumdoor/ui/brand";
import { Amount } from "@sumdoor/ui/components/amount";
import { Button } from "@sumdoor/ui/components/button";
import { EmptyState } from "@sumdoor/ui/components/empty-state";
import { Kbd } from "@sumdoor/ui/components/kbd";
import { LogoImg } from "@sumdoor/ui/components/logo-img";
import { StatusChip } from "@sumdoor/ui/components/status-chip";
import { TOKEN_GALLERY_ROWS } from "@sumdoor/ui/gallery/tokens";
import { getTranslations } from "next-intl/server";
import { cookies } from "next/headers";
import { notFound } from "next/navigation";
import { connection } from "next/server";

import { canAccessDesignSystem } from "../../../../components/design-system/access";
import { CategoryPickerDemo } from "../../../../components/design-system/category-picker-demo";
import { GalleryInteractiveSections } from "../../../../components/design-system/gallery-client";
import { SankeyGallery } from "../../../../components/design-system/sankey-gallery";
import { TableDemo } from "../../../../components/design-system/table-demo";
import {
  DEMO_TABLE_DEFAULTS,
  DESIGN_SYSTEM_TABLE_ID,
} from "../../../../components/design-system/table-demo-config";
import { ThemeToggle } from "../../../../components/design-system/theme-toggle";
import { TokenTable } from "../../../../components/design-system/token-table";
import { readTableSettings, TABLE_SETTINGS_COOKIE } from "../../../../lib/table-settings";
import { HydrateClient, prefetch, trpc } from "../../../../trpc/server";
import { galleryMarks } from "./logo-fixtures";

const signedAmount = ({ amount, sign }: { amount: string; sign: "minus" | "plus" | "unsigned" }) =>
  sign === "minus" ? `minus ${amount}` : sign === "plus" ? `plus ${amount}` : amount;

const CURRENCY_FIXTURES = [
  {
    id: "gbp-inflow",
    title: `${owner.currency.code} inflow (exponent ${owner.currency.exponent})`,
    amountMinor: 245050,
    currency: owner.currency,
    mask: false as const,
  },
  {
    id: "usd-outflow",
    title: `USD outflow in ${SOURCE_LOCALE} (exponent 2)`,
    amountMinor: -4250,
    currency: { code: "USD", exponent: 2 },
    mask: false as const,
  },
  {
    id: "eur-inflow",
    title: "EUR inflow (exponent 2)",
    amountMinor: 89200,
    currency: { code: "EUR", exponent: 2 },
    mask: false as const,
  },
  {
    id: "jpy-outflow",
    title: "JPY outflow (exponent 0)",
    amountMinor: -14800,
    currency: { code: "JPY", exponent: 0 },
    mask: false as const,
  },
  {
    id: "kwd-inflow",
    title: "KWD inflow (exponent 3)",
    amountMinor: 12345,
    currency: { code: "KWD", exponent: 3 },
    mask: false as const,
  },
] as const;

const PLATFORM_ADMIN_VERIFIED = false;

export default async function DesignSystemPage() {
  await connection();
  if (
    !canAccessDesignSystem({
      vercelEnv: process.env.VERCEL_ENV,
      isPlatformAdmin: PLATFORM_ADMIN_VERIFIED,
    })
  ) {
    notFound();
  }

  await prefetch(trpc.categories.list.queryOptions());
  const t = await getTranslations("ui.merchantLogos");
  const failed = "data:image/webp;base64,AA==";
  const logos = [
    { caption: t("takedown"), name: t("grove"), src: galleryMarks.grove, takenDown: true },
    { caption: t("private"), name: t("grove"), src: galleryMarks.grove },
    { caption: t("admin"), name: t("fold"), src: galleryMarks.fold },
    { caption: t("provider"), name: t("tide"), src: galleryMarks.tide },
    {
      caption: t("browser"),
      name: t("orbit"),
      domain: "orbit.invalid",
      brandfetchClientId: "gallery/demo",
    },
    {
      caption: t("error"),
      name: t("clay"),
      src: failed,
    },
    { caption: t("disabled"), name: t("paper"), domain: "paper.invalid" },
    { caption: t("missing"), name: t("bell") },
  ];
  const tokenRows = TOKEN_GALLERY_ROWS;
  const cookieStore = await cookies();
  const initialTableSettings = readTableSettings(
    cookieStore.get(TABLE_SETTINGS_COOKIE)?.value,
    DESIGN_SYSTEM_TABLE_ID,
    DEMO_TABLE_DEFAULTS,
  );

  return (
    <main className="mx-auto max-w-6xl space-y-10 px-4 py-8 sm:px-6">
      <header className="flex flex-wrap items-center justify-between gap-4 border-b border-border pb-6">
        <div className="space-y-1">
          <Lockup />
          <h1 className="text-2xl font-semibold tracking-tight">Design system</h1>
          <p className="text-sm text-muted-foreground">
            Measured roles, primitives, state vocabulary, and chart shells in light and dark modes.
          </p>
        </div>
        <ThemeToggle />
      </header>

      <SankeyGallery />

      <section aria-labelledby="gallery-brand-heading" className="space-y-4">
        <h2 id="gallery-brand-heading" className="text-base font-medium">
          Brand identity
        </h2>
        <div className="flex flex-wrap items-center gap-8 rounded-md border border-border bg-card p-4">
          <Mark size={24} />
          <Mark size={40} />
          <Wordmark />
          <Lockup />
        </div>
      </section>

      <section aria-labelledby="gallery-logos-heading" className="space-y-4">
        <div className="space-y-1">
          <h2 id="gallery-logos-heading" className="text-base font-medium">
            {t("heading")}
          </h2>
          <p className="text-sm text-muted-foreground">{t("description")}</p>
        </div>
        <ol className="grid grid-cols-2 gap-x-3 gap-y-6 rounded-md border border-border bg-card p-4 lg:grid-cols-4">
          {logos.map(({ caption, ...logo }) => (
            <li key={caption} className="flex flex-col gap-2 sm:flex-row sm:items-center sm:gap-3">
              <LogoImg {...logo} size={40} />
              <div>
                <p className="text-sm font-medium">{logo.name}</p>
                <p className="text-xs text-muted-foreground">{caption}</p>
              </div>
            </li>
          ))}
        </ol>
      </section>

      <section aria-labelledby="gallery-amounts-heading" className="space-y-4">
        <h2 id="gallery-amounts-heading" className="text-base font-medium">
          Amounts across currencies
        </h2>
        <div className="grid gap-3 rounded-md border border-border bg-card p-4 sm:grid-cols-2 lg:grid-cols-3">
          {CURRENCY_FIXTURES.map((item) => (
            <div
              key={item.id}
              data-testid={item.id}
              className="flex items-center justify-between gap-4 rounded-md border border-border bg-background px-3 py-2"
            >
              <span className="text-xs text-muted-foreground">{item.title}</span>
              <Amount
                amountMinor={item.amountMinor}
                currency={item.currency}
                locale={SOURCE_LOCALE}
                signedLabel={signedAmount}
              />
            </div>
          ))}
          <div
            data-testid="gbp-masked"
            className="flex items-center justify-between gap-4 rounded-md border border-border bg-background px-3 py-2"
          >
            <span className="text-xs text-muted-foreground">Masked amount</span>
            <Amount
              amountMinor={245050}
              currency={owner.currency}
              locale={SOURCE_LOCALE}
              mask
              maskedLabel="Hidden amount"
              signedLabel={signedAmount}
            />
          </div>
        </div>
      </section>

      <section aria-labelledby="gallery-status-heading" className="space-y-4">
        <h2 id="gallery-status-heading" className="text-base font-medium">
          StatusChip variants
        </h2>
        <div className="flex flex-wrap items-center gap-3 rounded-md border border-border bg-card p-4">
          <StatusChip word="Synced" variant="positive" />
          <StatusChip word="Posted" variant="positive" tone="quiet" />
          <StatusChip word="Needs review" variant="warning" />
          <StatusChip word="Updating" variant="info" />
          <StatusChip word="Overdue" variant="danger" />
          <StatusChip word="Not available" variant="neutral" />
          <StatusChip word="Manual" variant="neutral" tone="quiet" />
        </div>
      </section>

      <section aria-labelledby="gallery-primitives-heading" className="space-y-4">
        <h2 id="gallery-primitives-heading" className="text-base font-medium">
          Logos, keyboard hints, and empty states
        </h2>
        <div className="flex flex-wrap items-center gap-6 rounded-md border border-border bg-card p-4">
          <div className="flex items-center gap-3">
            <LogoImg name="Monzo Bank" size={24} />
            <LogoImg name="Transport for London" size={32} />
            <LogoImg name="Octopus Energy" size={40} />
          </div>
          <div className="flex items-center gap-2">
            <Kbd label="Open command menu">⌘K</Kbd>
            <Kbd label="Mask amounts">m</Kbd>
            <Kbd label="Close sheet">Esc</Kbd>
          </div>
        </div>
        <div className="grid gap-4 md:grid-cols-3">
          <EmptyState
            variant="no_data"
            title="No accounts yet"
            body="Import a CSV or add a manual account to start."
            action={
              <Button type="button" variant="outline">
                Add your data
              </Button>
            }
          />
          <EmptyState
            variant="none_yet"
            title="No bills on the calendar yet"
            body="Confirm a suggested recurring payment to add it."
            action={
              <Button type="button" variant="outline">
                Review suggestions
              </Button>
            }
          />
          <EmptyState
            variant="no_match"
            title="Nothing matches these filters"
            action={
              <Button type="button" variant="outline">
                Clear filters
              </Button>
            }
          />
        </div>
      </section>

      <GalleryInteractiveSections />

      <HydrateClient>
        <CategoryPickerDemo />
      </HydrateClient>

      <TableDemo initialSettings={initialTableSettings} />

      <section aria-labelledby="gallery-tokens-heading" className="space-y-4">
        <h2 id="gallery-tokens-heading" className="text-base font-medium">
          Measured tokens ({tokenRows.length})
        </h2>
        <TokenTable rows={tokenRows} />
      </section>
    </main>
  );
}
