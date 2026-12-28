"use client";

import { Button } from "@sumdoor/ui/components/button";
import { FileTextIcon, InboxIcon, SearchIcon, StoreIcon } from "@sumdoor/ui/components/icons";
import { Input } from "@sumdoor/ui/components/input";
import { LogoImg } from "@sumdoor/ui/components/logo-img";
import { StatusChip } from "@sumdoor/ui/components/status-chip";
import { cn, focusRing } from "@sumdoor/ui/lib/utils";
import { useQuery } from "@tanstack/react-query";
import { useFormatter, useTranslations } from "next-intl";
import Link from "next/link";
import { useQueryState } from "nuqs";
import { useState } from "react";

import { governanceSearch } from "../../../../lib/search-params/governance";
import { useTRPC } from "../../../../trpc/client";
import { MerchantForm, ProposalForm, type Queue } from "./decisions";

const tabs = [
  { key: "directory", href: "/admin/merchants", icon: StoreIcon },
  { key: "submissions", href: "/admin/submissions", icon: InboxIcon },
  { key: "audit", href: "/admin/audit", icon: FileTextIcon },
] as const;
type View = (typeof tabs)[number]["key"];
const statusColours = {
  approved: "positive",
  pending: "warning",
  rejected: "danger",
  retired: "neutral",
} as const;
function Status({ status }: { status: Queue["directory"][number]["status"] }) {
  const t = useTranslations("ui.governance");
  const words = {
    approved: t("status.approved"),
    pending: t("status.pending"),
    rejected: t("status.rejected"),
    retired: t("status.retired"),
  };
  return <StatusChip variant={statusColours[status]} word={words[status]} size="sm" />;
}

function Directory({ rows }: { rows: Queue["directory"] }) {
  const t = useTranslations("ui.governance");
  const [selected, setSelected] = useState<string | null>(null);
  return (
    <ul className="divide-y divide-border overflow-hidden rounded-md border border-border bg-card">
      {rows.map((m) => {
        const open = selected === m.id;
        return (
          <li key={m.id}>
            <div className="flex items-center gap-3 p-4 md:px-6">
              <LogoImg name={m.canonicalName} size={36} takenDown={m.takedown} />
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <h2 className="font-medium wrap-anywhere">{m.canonicalName}</h2>
                  <Status status={m.status} />
                  {m.takedown ? (
                    <StatusChip word={t("hidden")} variant="warning" size="sm" />
                  ) : null}
                </div>
                {m.domain ? (
                  <p className="mt-1 text-xs wrap-anywhere text-muted-foreground">{m.domain}</p>
                ) : null}
              </div>
              {m.status === "approved" ? (
                <Button
                  size="sm"
                  variant="outline"
                  aria-expanded={open}
                  onClick={() => setSelected(open ? null : m.id)}
                >
                  {open ? t("close") : t("manage")}
                </Button>
              ) : null}
            </div>
            {open && m.status === "approved" ? <MerchantForm key={m.id} merchant={m} /> : null}
          </li>
        );
      })}
    </ul>
  );
}

function Submissions({ groups }: { groups: Queue["groups"] }) {
  const t = useTranslations("ui.governance");
  return (
    <div className="space-y-6">
      {groups.map(({ proposals, spaceCount }) => (
        <section
          key={proposals[0]?.submissionId}
          className="overflow-hidden rounded-md border border-border bg-card"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-muted px-4 py-3 md:px-6">
            <h2 className="font-medium">{t("count")}</h2>
            <span className="font-mono text-xs tabular-nums">{spaceCount}</span>
          </div>
          <div className="divide-y divide-border">
            {proposals.map((p) => (
              <article
                className="grid gap-6 p-4 md:grid-cols-2 md:gap-10 md:p-6"
                key={p.submissionId}
              >
                <div className="min-w-0 space-y-5">
                  <div className="space-y-3 rounded-md border border-border bg-background p-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <StatusChip variant="warning" word={t("untrusted")} />
                      <span className="text-xs text-muted-foreground">
                        {p.kind === "new" ? t("new") : t("correction")}
                      </span>
                    </div>
                    <h3 className="text-lg font-semibold wrap-anywhere">
                      <bdi>{p.submitted.proposedName}</bdi>
                    </h3>
                    <dl className="space-y-3">
                      {p.submitted.domain ? (
                        <div>
                          <dt className="text-xs text-muted-foreground">{t("website")}</dt>
                          <dd className="wrap-anywhere">
                            <bdi>{p.submitted.domain}</bdi>
                          </dd>
                        </div>
                      ) : null}
                      <div>
                        <dt className="text-xs text-muted-foreground">{t("description")}</dt>
                        <dd className="font-mono text-sm wrap-anywhere">
                          <bdi>{p.submitted.descriptor}</bdi>
                        </dd>
                      </div>
                    </dl>
                  </div>
                  <div className="space-y-2">
                    <h3 className="font-medium">{t("hits")}</h3>
                    {p.dedupHits.length ? (
                      p.dedupHits.map((hit) => (
                        <div key={hit.id} className="flex flex-wrap items-center gap-2">
                          <span className="wrap-anywhere">{hit.canonicalName}</span>
                          {hit.domain ? (
                            <span className="wrap-anywhere text-muted-foreground">
                              {hit.domain}
                            </span>
                          ) : null}
                          <Status status={hit.status} />
                        </div>
                      ))
                    ) : (
                      <p className="text-muted-foreground">{t("none")}</p>
                    )}
                  </div>
                </div>
                <ProposalForm proposal={p} />
              </article>
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}

const actions = {
  "merchants.approve": "approve",
  "merchants.reject": "reject",
  "merchants.update": "update",
  "merchants.retire": "retire",
  "merchants.takedown": "takedown",
} as const;
function Audit({ rows }: { rows: Queue["audit"] }) {
  const t = useTranslations("ui.governance");
  const format = useFormatter();
  const words = {
    approve: t("decisions.approve"),
    reject: t("decisions.reject"),
    retire: t("decisions.retire"),
    update: t("decisions.update"),
    takedown: t("decisions.takedown"),
    lift: t("decisions.lift"),
  };
  return (
    <div className="overflow-hidden rounded-md border border-border bg-card">
      <div className="hidden grid-cols-[1fr_1.5fr_2fr] gap-4 border-b border-border bg-muted px-5 py-3 text-xs font-medium md:grid">
        <span>{t("decision")}</span>
        <span>{t("when")}</span>
        <span>{t("target")}</span>
      </div>
      <ol className="divide-y divide-border">
        {rows.map((row) => {
          const action = row.lifted ? "lift" : actions[row.door];
          return (
            <li
              key={row.id}
              className="grid grid-cols-[auto_1fr] items-center gap-2 px-4 py-4 md:grid-cols-[1fr_1.5fr_2fr] md:gap-4 md:px-5"
            >
              <div>
                <StatusChip
                  variant={
                    action === "reject" || action === "retire"
                      ? "neutral"
                      : action === "takedown"
                        ? "warning"
                        : "info"
                  }
                  word={words[action]}
                />
              </div>
              <time
                dateTime={row.at}
                className="text-right font-mono text-xs tabular-nums md:text-left"
              >
                {format.dateTime(new Date(row.at), {
                  year: "numeric",
                  month: "short",
                  day: "numeric",
                  hour: "2-digit",
                  minute: "2-digit",
                  timeZoneName: "short",
                  timeZone: "UTC",
                })}
              </time>
              <span className="col-span-2 font-mono text-xs wrap-anywhere text-muted-foreground md:col-span-1">
                {row.targetId}
              </span>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

function Records({ view, data, query }: { view: View; data: Queue; query: string }) {
  const t = useTranslations("ui.governance");
  const matches = (value: string | null) =>
    value?.toLowerCase().includes(query.trim().toLowerCase());
  const empty = (
    <p className="rounded-md border border-border p-10 text-center text-muted-foreground">
      {t("empty")}
    </p>
  );
  switch (view) {
    case "directory": {
      const rows = data.directory.filter(
        (row) => matches(row.canonicalName) || matches(row.domain),
      );
      return rows.length ? <Directory rows={rows} /> : empty;
    }
    case "submissions": {
      const groups = data.groups.filter((group) =>
        group.proposals.some(
          ({ submitted }) => matches(submitted.proposedName) || matches(submitted.domain),
        ),
      );
      return groups.length ? <Submissions groups={groups} /> : empty;
    }
    case "audit": {
      const rows = data.audit.filter((row) => matches(row.targetId));
      return rows.length ? <Audit rows={rows} /> : empty;
    }
    default:
      return view satisfies never;
  }
}

export function Review({ view }: { view: View }) {
  const t = useTranslations("ui.governance");
  const trpc = useTRPC();
  const { data, isError } = useQuery(
    trpc.merchants.reviewQueue.queryOptions({ view }, { retry: false }),
  );
  const [query, setQuery] = useQueryState("q", governanceSearch);
  const search = view === "audit" ? t("searchAudit") : t("search");
  const titles = { directory: t("directory"), submissions: t("submissions"), audit: t("audit") };
  const info = {
    directory: t("directoryInfo"),
    submissions: t("submissionsInfo"),
    audit: t("auditInfo"),
  };
  return (
    <>
      <nav aria-label={t("title")} className="flex gap-1 border-b border-border py-3">
        {tabs.map(({ key, href, icon: Icon }) => (
          <Link
            key={key}
            href={href}
            aria-current={view === key ? "page" : undefined}
            className={cn(
              "inline-flex h-9 items-center gap-2 rounded-md px-2 text-sm font-medium md:px-3",
              focusRing,
              view === key
                ? "bg-accent text-foreground"
                : "text-muted-foreground hover:bg-accent hover:text-foreground",
            )}
          >
            <Icon aria-hidden="true" className="hidden md:block" size="row" />
            {titles[key]}
          </Link>
        ))}
      </nav>
      <div className="flex flex-col gap-4 py-6 md:flex-row md:items-end md:justify-between md:py-8">
        <div className="max-w-lg space-y-1">
          <h1 className="text-2xl font-semibold tracking-tight">{titles[view]}</h1>
          <p className="text-muted-foreground">{info[view]}</p>
        </div>
        <div className="relative shrink-0 md:w-72">
          <SearchIcon
            aria-hidden="true"
            size="row"
            className="pointer-events-none absolute top-2.5 left-3 text-muted-foreground"
          />
          <Input
            className="pl-9"
            type="search"
            aria-label={search}
            placeholder={search}
            value={query}
            onChange={(e) => void setQuery(e.currentTarget.value)}
          />
        </div>
      </div>
      {isError ? (
        <p role="alert">{t("readFailed")}</p>
      ) : data ? (
        <Records view={view} data={data} query={query} />
      ) : (
        <p role="status">{t("loading")}</p>
      )}
    </>
  );
}
