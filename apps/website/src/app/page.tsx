import {
  ArrowLeftRightIcon,
  CalendarIcon,
  Columns3Icon,
  GitForkIcon,
  TrendingUpIcon,
  WalletIcon,
} from "@sumdoor/ui/components/icons";
import { StatusChip } from "@sumdoor/ui/components/status-chip";

const DOORS = [
  {
    surface: "Dashboard",
    route: "app.sumdoor.com",
    summary: "Chat-first home, Sankey cash flow, bills calendar, trips map and payoff planner.",
  },
  {
    surface: "MCP server",
    route: "api.sumdoor.com/mcp",
    summary:
      "Stateless Model Context Protocol with scoped read and write permissions for AI agents.",
  },
  {
    surface: "REST API",
    route: "api.sumdoor.com/v1",
    summary: "Typed OpenAPI 3.1 contract serving the exact JSON shape every view renders.",
  },
  {
    surface: "CLI",
    route: "sumdoor",
    summary: "Terminal commands for scripts, CSV imports, exports and automated reconciliation.",
  },
] as const;

const CAPABILITIES = [
  {
    icon: GitForkIcon,
    title: "Cash-flow Sankey",
    body: "Trace income into essential spend, discretionary spend, fees, savings and debt principal without double-counting transfers.",
  },
  {
    icon: ArrowLeftRightIcon,
    title: "Multi-currency ledger",
    body: "Exact minor-unit accounting across accounts, wallets, cards and investments with transaction-date FX snapshots.",
  },
  {
    icon: CalendarIcon,
    title: "Bills & recurring",
    body: "Confirmed recurring schedules with projected account coverage and early warnings before a payment is missed.",
  },
  {
    icon: WalletIcon,
    title: "Envelope budgets",
    body: "Per-currency envelopes, safe-to-spend calculations and explicit missing-data states instead of silent fallback figures.",
  },
  {
    icon: TrendingUpIcon,
    title: "Payoff & net worth",
    body: "Statement-aware card and loan payoff schedules paired with asset and liability history across markets.",
  },
  {
    icon: Columns3Icon,
    title: "Agent-native controls",
    body: "Row-level isolation per Space, scoped tokens, full audit trails and explicit confirmation tokens for destructive writes.",
  },
] as const;

const CONTRACT_SAMPLE = `{
  "system": "sumdoor",
  "status": "coming_soon",
  "architecture": "agent-first",
  "doors": ["dashboard", "mcp", "rest-v1", "cli"],
  "tenancy": "single-user-space",
  "accounting": "minor-units + tx-date-fx",
  "controls": ["rls", "scoped-tokens", "audit-trail"]
}`;

export default function HomePage() {
  return (
    <main className="mx-auto flex max-w-5xl flex-col gap-12 px-4 py-12 md:gap-16 md:px-6 md:py-20">
      <section aria-labelledby="hero-heading" className="flex flex-col gap-6">
        <p className="font-mono text-xs tabular-nums text-muted-foreground">
          Private beta · In development
        </p>

        <div className="flex max-w-3xl flex-col gap-4">
          <h1
            id="hero-heading"
            className="text-3xl font-semibold tracking-tight text-foreground sm:text-4xl"
          >
            An agent-first personal finance system.
          </h1>
          <p className="max-w-2xl text-base leading-7 text-muted-foreground">
            Sumdoor is a single-user, multi-currency personal finance system built from the start
            for both people and AI agents. Every capability ships once as a typed Door across the
            dashboard, MCP server, REST API and CLI.
          </p>
        </div>

        <div className="overflow-hidden rounded-md border border-border bg-card">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-muted px-4 py-2.5">
            <span className="font-mono text-xs text-foreground">
              One capability contract · Four doors
            </span>
            <span className="font-mono text-xs tabular-nums text-muted-foreground">
              Web · MCP · REST /v1 · CLI
            </span>
          </div>

          <div className="grid divide-y divide-border lg:grid-cols-12 lg:divide-x lg:divide-y-0">
            <ul className="min-w-0 divide-y divide-border lg:col-span-7">
              {DOORS.map((door) => (
                <li key={door.surface} className="flex flex-col gap-1 px-4 py-3.5">
                  <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
                    <span className="text-sm font-medium text-foreground">{door.surface}</span>
                    <code className="font-mono text-xs tabular-nums text-muted-foreground">
                      {door.route}
                    </code>
                  </div>
                  <p className="text-xs leading-5 text-muted-foreground">{door.summary}</p>
                </li>
              ))}
            </ul>

            <div className="flex min-w-0 flex-col justify-between gap-4 bg-background p-4 lg:col-span-5">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-2.5">
                <code className="font-mono text-xs text-foreground">$ sumdoor status --json</code>
                <span className="font-mono text-2xs text-muted-foreground">application/json</span>
              </div>
              <pre className="overflow-x-auto font-mono text-xs leading-6 tabular-nums text-foreground">
                <code>{CONTRACT_SAMPLE}</code>
              </pre>
              <p className="border-t border-border pt-2.5 text-xs text-muted-foreground">
                Every view renders the exact JSON its Door returns, with no hidden UI-only logic.
              </p>
            </div>
          </div>
        </div>
      </section>

      <section aria-labelledby="capabilities-heading" className="flex flex-col gap-5">
        <div className="flex flex-col gap-1.5">
          <h2
            id="capabilities-heading"
            className="text-lg font-semibold tracking-tight text-foreground"
          >
            Built for precision and delegation
          </h2>
          <p className="max-w-2xl text-sm text-muted-foreground">
            Designed to give you and your Assistant a single, auditable ledger across accounts,
            currencies and countries.
          </p>
        </div>

        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {CAPABILITIES.map(({ icon: Icon, title, body }) => (
            <article
              key={title}
              className="flex flex-col gap-2.5 rounded-md border border-border bg-card p-4"
            >
              <div className="flex items-center gap-2 text-foreground">
                <Icon size="row" aria-hidden="true" className="shrink-0 text-muted-foreground" />
                <h3 className="text-sm font-medium text-foreground">{title}</h3>
              </div>
              <p className="text-xs leading-5 text-muted-foreground">{body}</p>
            </article>
          ))}
        </div>
      </section>

      <section
        aria-labelledby="rollout-heading"
        className="flex flex-col gap-4 rounded-md border border-border bg-card p-5 sm:flex-row sm:items-center sm:justify-between"
      >
        <div className="flex max-w-2xl flex-col gap-1">
          <h2 id="rollout-heading" className="text-sm font-medium text-foreground">
            Private beta rollout
          </h2>
          <p className="text-xs leading-5 text-muted-foreground">
            Launching first with UK bank connections alongside CSV import and manual ledgers for
            every market. Built by Comonad Limited with TLS, AES-256-GCM encryption and no-retention
            AI calls.
          </p>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <StatusChip variant="neutral" word="Invite only" />
        </div>
      </section>
    </main>
  );
}
