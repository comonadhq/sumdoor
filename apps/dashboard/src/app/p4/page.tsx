import { Search } from "lucide-react";
import type { Metadata } from "next";
import type { ReactNode } from "react";
import { Amount, type Currency, MoneyOrNa } from "../../components/p4/amount";
import { MarkArch, MarkLedger, Wordmark } from "../../components/p4/brand";
import { Button } from "../../components/p4/button";
import {
  Checkbox,
  DialogDemo,
  MaskSwitch,
  Select,
  SheetDemo,
  Tabs,
  TextInput,
} from "../../components/p4/controls";
import { Kbd } from "../../components/p4/kbd";
import { LogoImg } from "../../components/p4/logo-img";
import { MaskProvider } from "../../components/p4/mask";
import { StatusChip, type StatusVariant } from "../../components/p4/status-chip";
import { ThemeSwitch } from "../../components/p4/theme-switch";
import { type TokenGroup, TokenSwatches } from "../../components/p4/token-swatches";
import { TransactionsTable } from "../../components/p4/transactions";

export const metadata: Metadata = { title: "P4 tokens gallery · Nech" };

const TEXT = 4.5;
const UI = 3;
const PAGE = ["background", "card"] as const;
const ROW = ["background", "card", "accent"] as const;

const TOKEN_GROUPS: readonly TokenGroup[] = [
  {
    title: "Surfaces and text",
    tokens: [
      { name: "background" },
      { name: "foreground", on: PAGE, min: TEXT },
      { name: "card" },
      { name: "card-foreground", on: ["card"], min: TEXT },
      { name: "popover" },
      { name: "popover-foreground", on: ["popover"], min: TEXT },
      { name: "muted" },
      { name: "muted-foreground", on: ["background", "card", "muted", "accent"], min: TEXT },
      { name: "accent" },
      { name: "border" },
      { name: "input", on: PAGE, min: UI },
      { name: "ring", on: PAGE, min: UI },
      { name: "overlay" },
    ],
  },
  {
    title: "Action and money",
    tokens: [
      { name: "primary", on: PAGE, min: UI },
      { name: "primary-foreground", on: ["primary"], min: TEXT },
      { name: "destructive", on: PAGE, min: UI },
      { name: "destructive-foreground", on: ["destructive"], min: TEXT },
      { name: "inflow", on: ["background", "card", "accent", "muted"], min: TEXT },
      { name: "transfer", on: ROW, min: TEXT },
      { name: "pending", on: ROW, min: TEXT },
    ],
  },
  {
    title: "Status",
    tokens: [
      { name: "positive-ink", on: ["positive-soft", ...ROW], min: TEXT },
      { name: "positive-soft" },
      { name: "warning-ink", on: ["warning-soft", ...ROW], min: TEXT },
      { name: "warning-soft" },
      { name: "info-ink", on: ["info-soft", ...ROW], min: TEXT },
      { name: "info-soft" },
      { name: "danger-ink", on: ["danger-soft", ...ROW], min: TEXT },
      { name: "danger-soft" },
      { name: "neutral-ink", on: ["neutral-soft", ...ROW], min: TEXT },
      { name: "neutral-soft" },
    ],
  },
  {
    title: "Allocation bands",
    tokens: [
      { name: "band-income", on: PAGE, min: UI },
      { name: "band-essential", on: PAGE, min: UI },
      { name: "band-discretionary", on: PAGE, min: UI },
      { name: "band-fees", on: PAGE, min: UI },
      { name: "band-savings", on: PAGE, min: UI },
      { name: "band-debt", on: PAGE, min: UI },
      { name: "band-kept", on: PAGE, min: UI },
      { name: "band-refunds", on: PAGE, min: UI },
    ],
  },
  {
    title: "Charts",
    tokens: [
      { name: "data", on: PAGE, min: UI },
      { name: "chart-1" },
      { name: "chart-2" },
      { name: "chart-3" },
      { name: "chart-4" },
      { name: "chart-5" },
      { name: "chart-6" },
      { name: "chart-7" },
      { name: "chart-8" },
      { name: "liability" },
      { name: "chart-grid" },
      { name: "chart-axis", on: PAGE, min: TEXT },
      { name: "chart-cursor", on: PAGE, min: UI },
    ],
  },
  {
    title: "Sidebar aliases",
    tokens: [
      { name: "sidebar" },
      { name: "sidebar-foreground", on: ["sidebar"], min: TEXT },
      { name: "sidebar-accent" },
      { name: "sidebar-border" },
      { name: "sidebar-ring", on: ["sidebar"], min: UI },
    ],
  },
];

const SECTIONS = [
  ["tokens", "Tokens"],
  ["theme", "Theme"],
  ["status", "StatusChip"],
  ["amount", "Amount"],
  ["table", "Transactions"],
  ["controls", "Controls"],
  ["logo", "LogoImg"],
  ["brand", "Brand"],
  ["mobile", "Mobile"],
] as const;

const STATUS_WORDS: readonly { variant: StatusVariant; words: readonly string[] }[] = [
  { variant: "positive", words: ["Posted", "Synced", "Matched", "Reconciled"] },
  { variant: "warning", words: ["Pending", "Needs review", "Partial", "Conversion due"] },
  { variant: "info", words: ["Syncing", "Processing", "Updating"] },
  { variant: "danger", words: ["Sync failed", "Needs reauth", "Expired", "Overdue"] },
  { variant: "neutral", words: ["Not available", "Not enabled", "Manual", "Disconnected"] },
];

const AMOUNTS: readonly { currency: Currency; inflow: number; outflow: number }[] = [
  { currency: "GBP", inflow: 120000, outflow: -2340 },
  { currency: "EUR", inflow: 98050, outflow: -860 },
  { currency: "USD", inflow: 2500000, outflow: -1899 },
  { currency: "JPY", inflow: 185000, outflow: -1850 },
];

const TYPE_SCALE: readonly { size: string; className: string; use: string }[] = [
  { size: "11px", className: "text-[11px]", use: "Metadata, kbd" },
  { size: "12px", className: "text-xs", use: "Metadata, chips" },
  { size: "13px", className: "text-[13px]", use: "Money in tables (mono)" },
  { size: "14 / 20px", className: "text-sm", use: "Body" },
  { size: "16px", className: "text-base", use: "Card titles" },
  { size: "20px", className: "text-xl", use: "Section titles" },
  { size: "24px", className: "text-2xl", use: "Page titles" },
];

function Section({
  id,
  title,
  lead,
  children,
}: {
  id: string;
  title: string;
  lead: string;
  children: ReactNode;
}) {
  return (
    <section
      id={id}
      aria-labelledby={`${id}-title`}
      className="scroll-mt-20 border-border border-t py-8"
    >
      <h2 id={`${id}-title`} className="font-semibold text-xl tracking-tight">
        {title}
      </h2>
      <p className="mt-1 max-w-2xl text-muted-foreground">{lead}</p>
      <div className="mt-6">{children}</div>
    </section>
  );
}

function ThemePanel({ theme, children }: { theme: "light" | "dark"; children: ReactNode }) {
  return (
    <div className={`${theme} rounded-md border border-border bg-background p-4 text-foreground`}>
      <p className="mb-3 font-medium text-muted-foreground text-xs uppercase tracking-wide">
        {theme === "light" ? "Light" : "Dark"}
      </p>
      {children}
    </div>
  );
}

function Card({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="rounded-md border border-border bg-card p-4 text-card-foreground">
      <h3 className="mb-3 font-medium text-base">{title}</h3>
      {children}
    </div>
  );
}

export default function P4GalleryPage() {
  return (
    <MaskProvider>
      <div className="min-h-dvh overflow-x-clip">
        <header className="sticky top-0 z-10 border-border border-b bg-background">
          <div className="mx-auto flex h-[70px] max-w-6xl items-center justify-between gap-4 px-4 md:px-6">
            <div className="flex items-center gap-3">
              <Wordmark height={24} />
              <span className="hidden text-muted-foreground sm:inline">P4 tokens gallery</span>
            </div>
            <ThemeSwitch />
          </div>
        </header>

        <main className="mx-auto max-w-6xl px-4 pb-24 md:px-6">
          <div className="py-8">
            <h1 className="font-semibold text-2xl tracking-tight">Tokens gallery</h1>
            <p className="mt-1 max-w-2xl text-muted-foreground">
              A rough prototype for P4. Every colour below is a token from one stylesheet. React to
              it, then B06 builds the real tokens, primitives and gallery from what you decide.
            </p>
            <nav aria-label="Sections" className="mt-4 flex flex-wrap gap-1.5">
              {SECTIONS.map(([id, name]) => (
                <a
                  key={id}
                  href={`#${id}`}
                  className="inline-flex h-7 items-center rounded-md border border-border px-2.5 text-xs hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-offset-2"
                >
                  {name}
                </a>
              ))}
            </nav>
          </div>

          <Section
            id="tokens"
            title="Tokens"
            lead="Semantic colour roles in light and dark, read from the stylesheet as the browser resolves them. Each text or control role shows its measured contrast on the surfaces it sits on."
          >
            <div className="flex flex-col gap-4">
              <ThemePanel theme="light">
                <TokenSwatches groups={TOKEN_GROUPS} />
              </ThemePanel>
              <ThemePanel theme="dark">
                <TokenSwatches groups={TOKEN_GROUPS} />
              </ThemePanel>
            </div>

            <div className="mt-8 grid gap-4 md:grid-cols-3">
              <Card title="Radii">
                <div className="flex flex-wrap items-end gap-4">
                  <div className="flex flex-col items-center gap-1.5">
                    <span className="h-9 w-20 rounded-md border border-input bg-background" />
                    <span className="text-muted-foreground text-xs">Control 6px</span>
                  </div>
                  <div className="flex flex-col items-center gap-1.5">
                    <span className="h-14 w-20 rounded-md border border-border bg-card" />
                    <span className="text-muted-foreground text-xs">Card 6px</span>
                  </div>
                  <div className="flex flex-col items-center gap-1.5">
                    <span className="h-14 w-20 rounded-table border border-border bg-muted" />
                    <span className="text-muted-foreground text-xs">Table 0</span>
                  </div>
                </div>
              </Card>
              <Card title="Spacing (4px grid)">
                <ul className="flex flex-col gap-1.5">
                  {[
                    ["4", "w-1"],
                    ["8", "w-2"],
                    ["12", "w-3"],
                    ["16", "w-4"],
                    ["24", "w-6"],
                    ["32", "w-8"],
                  ].map(([px, width]) => (
                    <li key={px} className="flex items-center gap-3">
                      <span className="tabular w-8 text-right font-mono text-muted-foreground text-xs">
                        {px}
                      </span>
                      <span className={`h-3 ${width} bg-foreground`} />
                    </li>
                  ))}
                </ul>
              </Card>
              <Card title="Hatch and elevation">
                <div className="flex gap-4">
                  <div className="flex flex-col items-center gap-1.5">
                    <span
                      className="h-14 w-20 rounded-md border border-border"
                      style={{ background: "var(--hatch)" }}
                    />
                    <span className="text-muted-foreground text-xs">Before history</span>
                  </div>
                  <div className="flex flex-col items-center gap-1.5">
                    <span className="h-14 w-20 rounded-md border border-border bg-popover shadow-sheet" />
                    <span className="text-muted-foreground text-xs">Sheet shadow</span>
                  </div>
                </div>
              </Card>
            </div>

            <div className="mt-4 grid gap-4 md:grid-cols-2">
              <Card title="Geist Sans">
                <ul className="flex flex-col gap-2">
                  {TYPE_SCALE.map((row) => (
                    <li key={row.size} className="flex items-baseline gap-3">
                      <span className="tabular w-20 shrink-0 font-mono text-muted-foreground text-xs">
                        {row.size}
                      </span>
                      <span className={`${row.className} truncate`}>{row.use}</span>
                    </li>
                  ))}
                </ul>
                <div className="mt-4 flex flex-wrap gap-4 border-border border-t pt-3">
                  <span className="font-normal">Regular 400</span>
                  <span className="font-medium">Medium 500</span>
                  <span className="font-semibold">Semibold 600</span>
                </div>
              </Card>
              <Card title="Geist Mono, tabular figures">
                <p className="tabular font-mono text-4xl tracking-tight">£12,480.55</p>
                <p className="mt-1 text-muted-foreground text-xs">Money hero, text-4xl</p>
                <div className="mt-4 grid grid-cols-2 gap-4 border-border border-t pt-3">
                  <div>
                    <p className="mb-1 text-muted-foreground text-xs">Mono tabular (do)</p>
                    <div className="tabular flex flex-col items-end font-mono text-[13px]">
                      <span>1,111.11</span>
                      <span>8,808.80</span>
                      <span>47.00</span>
                    </div>
                  </div>
                  <div>
                    <p className="mb-1 text-muted-foreground text-xs">Sans proportional (do not)</p>
                    <div className="flex flex-col items-end text-[13px]">
                      <span>1,111.11</span>
                      <span>8,808.80</span>
                      <span>47.00</span>
                    </div>
                  </div>
                </div>
              </Card>
            </div>
          </Section>

          <Section
            id="theme"
            title="Theme"
            lead="System is the default. A stored choice wins. A script at the top of the page sets the class before first paint, so there is no flash."
          >
            <div className="flex flex-wrap items-center gap-4">
              <ThemeSwitch />
              <span className="text-muted-foreground text-xs">
                The choice is kept in this browser only.
              </span>
            </div>
          </Section>

          <Section
            id="status"
            title="StatusChip"
            lead="Colour plus word, never colour alone. The quiet form (word and dot, no wash) is for dense tables."
          >
            <div className="grid gap-4 md:grid-cols-2">
              <Card title="Soft wash">
                <div className="flex flex-col gap-3">
                  {STATUS_WORDS.map(({ variant, words }) => (
                    <div key={variant} className="flex flex-wrap items-center gap-2">
                      <code className="w-16 font-mono text-muted-foreground text-xs">
                        {variant}
                      </code>
                      {words.map((word) => (
                        <StatusChip key={word} variant={variant} word={word} />
                      ))}
                    </div>
                  ))}
                </div>
              </Card>
              <Card title="Quiet, in a table">
                <div className="flex flex-col gap-3">
                  {STATUS_WORDS.map(({ variant, words }) => (
                    <div key={variant} className="flex flex-wrap items-center gap-4">
                      <code className="w-16 font-mono text-muted-foreground text-xs">
                        {variant}
                      </code>
                      {words.slice(0, 2).map((word) => (
                        <StatusChip key={word} variant={variant} word={word} quiet />
                      ))}
                    </div>
                  ))}
                </div>
              </Card>
            </div>
          </Section>

          <Section
            id="amount"
            title="Amount"
            lead="Inflow in the inflow token, outflow in the foreground and never red. A missing value is a word chip, never 0."
          >
            <table className="hidden w-full border-collapse rounded-table border border-border md:table">
              <thead className="bg-muted text-muted-foreground text-xs">
                <tr className="h-9">
                  <th className="px-3 text-left font-medium">Currency</th>
                  <th className="px-3 text-right font-medium">Inflow</th>
                  <th className="px-3 text-right font-medium">Outflow</th>
                  <th className="px-3 text-right font-medium">Nothing moved</th>
                  <th className="px-3 text-right font-medium">Missing value</th>
                </tr>
              </thead>
              <tbody className="text-[13px]">
                {AMOUNTS.map((row) => (
                  <tr key={row.currency} className="h-[45px] border-border border-t">
                    <td className="px-3 font-mono text-muted-foreground">{row.currency}</td>
                    <td className="px-3 text-right">
                      <Amount amountMinor={row.inflow} currency={row.currency} />
                    </td>
                    <td className="px-3 text-right">
                      <Amount amountMinor={row.outflow} currency={row.currency} />
                    </td>
                    <td className="px-3 text-right">
                      <Amount amountMinor={0} currency={row.currency} />
                    </td>
                    <td className="px-3 text-right">
                      <MoneyOrNa
                        quiet
                        read={{
                          state: "not_available",
                          reason: "No FX rate for this date yet",
                        }}
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <ul className="flex flex-col border border-border md:hidden">
              {AMOUNTS.map((row) => (
                <li
                  key={row.currency}
                  className="grid grid-cols-2 gap-x-4 gap-y-1 border-border border-t px-3 py-3 text-[13px] first:border-t-0"
                >
                  <span className="col-span-2 font-mono text-muted-foreground text-xs">
                    {row.currency}
                  </span>
                  <span className="text-muted-foreground text-xs">Inflow</span>
                  <Amount amountMinor={row.inflow} currency={row.currency} className="text-right" />
                  <span className="text-muted-foreground text-xs">Outflow</span>
                  <Amount
                    amountMinor={row.outflow}
                    currency={row.currency}
                    className="text-right"
                  />
                  <span className="text-muted-foreground text-xs">Nothing moved</span>
                  <Amount amountMinor={0} currency={row.currency} className="text-right" />
                  <span className="text-muted-foreground text-xs">Missing value</span>
                  <span className="text-right">
                    <MoneyOrNa
                      quiet
                      read={{ state: "not_available", reason: "No FX rate for this date yet" }}
                    />
                  </span>
                </li>
              ))}
            </ul>
            <p className="mt-3 text-muted-foreground text-xs">
              JPY has exponent 0, so 1850 minor units render as ¥1,850. Hover, focus or tap the chip
              for its reason. Press m to mask every amount.
            </p>
          </Section>

          <Section
            id="table"
            title="Transactions"
            lead="Square, dense, 45px rows. Pending is greyed with a dashed rule. A Transfer shows its glyph and a muted amount on both legs."
          >
            <TransactionsTable />
          </Section>

          <Section
            id="controls"
            title="Controls"
            lead="Buttons, inputs and overlays on 6px radii. Tab through them to see the 2px focus ring at a 2px offset."
          >
            <div className="grid gap-4 md:grid-cols-2">
              <Card title="Buttons">
                <div className="flex flex-col gap-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <Button>Primary</Button>
                    <Button variant="outline">Outline</Button>
                    <Button variant="ghost">Ghost</Button>
                    <Button variant="destructive">Delete</Button>
                    <Button disabled variant="outline">
                      Disabled
                    </Button>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Button variant="outline">Default h-9</Button>
                    <Button variant="outline" size="table">
                      Table h-8
                    </Button>
                    <Button variant="outline" size="chip">
                      Chip h-7
                    </Button>
                    <Button variant="outline" size="icon" aria-label="Search">
                      <Search aria-hidden size={16} strokeWidth={1.5} />
                    </Button>
                  </div>
                </div>
              </Card>
              <Card title="Fields">
                <div className="grid gap-3 sm:grid-cols-2">
                  <TextInput name="Nice name" placeholder="Corner Grocer" />
                  <Select name="Account" options={["Everyday GBP", "Savings GBP", "Travel EUR"]} />
                  <Checkbox name="Include pending" defaultChecked />
                  <MaskSwitch />
                </div>
              </Card>
              <Card title="Tabs">
                <Tabs
                  tabs={[
                    { name: "All", body: "Every Transaction in this Space." },
                    { name: "Needs review", body: "Rows waiting on you." },
                    { name: "Transfers", body: "Both legs of each Transfer." },
                  ]}
                />
              </Card>
              <Card title="Dialog and sheet">
                <div className="flex flex-wrap gap-2">
                  <DialogDemo />
                  <SheetDemo />
                </div>
                <ul className="mt-4 flex flex-wrap gap-x-4 gap-y-2 text-muted-foreground text-xs">
                  <li className="flex items-center gap-1.5">
                    <Kbd>⌘</Kbd>
                    <Kbd>K</Kbd> search
                  </li>
                  <li className="flex items-center gap-1.5">
                    <Kbd>[</Kbd>
                    <Kbd>]</Kbd> period
                  </li>
                  <li className="flex items-center gap-1.5">
                    <Kbd>j</Kbd>
                    <Kbd>k</Kbd> move
                  </li>
                  <li className="flex items-center gap-1.5">
                    <Kbd>m</Kbd> mask
                  </li>
                  <li className="flex items-center gap-1.5">
                    <Kbd>Esc</Kbd> close
                  </li>
                </ul>
              </Card>
            </div>
          </Section>

          <Section
            id="logo"
            title="LogoImg"
            lead="A plain img with lazy loading and an origin referrer policy, never the image optimiser. Two initials on the muted token when the source is absent or fails."
          >
            <div className="flex flex-wrap items-end gap-6">
              {[16, 24, 32, 48].map((size) => (
                <div key={size} className="flex flex-col items-center gap-1.5">
                  <LogoImg src="/p4/logos/corner-grocer.svg" name="Corner Grocer" size={size} />
                  <span className="tabular font-mono text-muted-foreground text-xs">{size}px</span>
                </div>
              ))}
              <div className="flex flex-col items-center gap-1.5">
                <LogoImg name="Fernhill Studio" size={48} />
                <span className="text-muted-foreground text-xs">No source</span>
              </div>
              <div className="flex flex-col items-center gap-1.5">
                <LogoImg src="/p4/logos/missing.svg" name="Bramble Café" size={48} />
                <span className="text-muted-foreground text-xs">Failed load</span>
              </div>
            </div>
          </Section>

          <Section
            id="brand"
            title="Brand"
            lead="A first pass. Ink only, drawn on the tokens, so it follows the theme. Two marks to choose from."
          >
            <div className="grid gap-4 md:grid-cols-2">
              {(["light", "dark"] as const).map((theme) => (
                <ThemePanel key={theme} theme={theme}>
                  <div className="flex flex-col gap-6 py-2">
                    <Wordmark height={40} />
                    <div className="flex items-end gap-6">
                      <div className="flex flex-col items-center gap-1.5">
                        <MarkArch size={48} />
                        <span className="text-muted-foreground text-xs">A · arch</span>
                      </div>
                      <div className="flex flex-col items-center gap-1.5">
                        <MarkLedger size={48} />
                        <span className="text-muted-foreground text-xs">B · ledger</span>
                      </div>
                      <div className="flex items-end gap-2">
                        <MarkArch size={16} />
                        <MarkArch size={24} />
                        <MarkLedger size={16} />
                        <MarkLedger size={24} />
                      </div>
                    </div>
                  </div>
                </ThemePanel>
              ))}
            </div>
          </Section>

          <Section
            id="mobile"
            title="Mobile"
            lead="At 390px the page keeps a 16px gutter and no sideways scroll. The Transactions table becomes a card list built from the same rows."
          >
            <p className="text-muted-foreground">
              Narrow the window, or open this page on a phone, to check it.
            </p>
          </Section>
        </main>
      </div>
    </MaskProvider>
  );
}
