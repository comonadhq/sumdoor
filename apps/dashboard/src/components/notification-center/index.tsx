"use client";

import { Button, buttonVariants } from "@sumdoor/ui/components/button";
import { EmptyState } from "@sumdoor/ui/components/empty-state";
import { BellIcon, CheckIcon, ChevronRightIcon } from "@sumdoor/ui/components/icons";
import {
  Popover,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from "@sumdoor/ui/components/popover";
import { Skeleton } from "@sumdoor/ui/components/skeleton";
import { StatusChip } from "@sumdoor/ui/components/status-chip";
import { cn } from "@sumdoor/ui/lib/utils";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useLocale, useTranslations } from "next-intl";
import Link from "next/link";
import { useQueryStates } from "nuqs";
import { useMemo, useState } from "react";

import { useRealtime } from "../../hooks/use-realtime";
import { NOTIFICATION_PARAMS } from "../../lib/search-params/notifications";
import { useTRPC } from "../../trpc/client";
import { LoadFailed } from "../accounts/load-failed";
import { noticesChanged, visibleGroups } from "./notices";

function useNotices() {
  const trpc = useTRPC();
  return useQuery(trpc.notifications.list.queryOptions({}));
}

export function NotificationCenter() {
  const t = useTranslations("notifications.centre");
  const trpc = useTRPC();
  const client = useQueryClient();
  const spaceId = useQuery(trpc.profile.get.queryOptions()).data?.space.id;
  useRealtime(spaceId, (event) => {
    if (spaceId && noticesChanged(spaceId, event))
      void client.invalidateQueries(trpc.notifications.list.pathFilter());
  });
  const [open, setOpen] = useState(false);
  const count = useNotices().data?.unreadCount;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        data-testid="notification-center-trigger"
        aria-label={count ? t("badge", { count }) : t("heading")}
        className={cn(buttonVariants({ variant: "ghost", size: "icon" }), "relative")}
      >
        <BellIcon aria-hidden="true" />
        {count ? (
          <span
            data-slot="unread-count"
            className="absolute -top-1 -right-1 min-w-5 rounded-md bg-primary px-1 font-mono text-xs leading-5 text-primary-foreground tabular-nums"
          >
            {count}
          </span>
        ) : null}
      </PopoverTrigger>
      <PopoverContent
        align="end"
        collisionPadding={12}
        className="w-96 max-w-(--available-width) space-y-3"
      >
        <PopoverTitle>{t("heading")}</PopoverTitle>
        <div className="max-h-[55dvh] overflow-y-auto">
          <NoticeList compact view="all" />
        </div>
        <Button
          className="w-full"
          variant="outline"
          onClick={() => setOpen(false)}
          render={<Link href="/notifications" />}
        >
          {t("viewAll")}
          <ChevronRightIcon aria-hidden="true" />
        </Button>
      </PopoverContent>
    </Popover>
  );
}

type Notice = NonNullable<
  ReturnType<typeof useNotices>["data"]
>["groups"][number]["notices"][number];

function NoticeRow({
  notice,
  compact,
  date,
}: {
  readonly notice: Notice;
  readonly compact: boolean;
  readonly date: Intl.DateTimeFormat;
}) {
  const t = useTranslations();
  return (
    <div className={cn("space-y-1.5 wrap-anywhere", compact ? "py-3" : "py-4")}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <time className="text-xs text-muted-foreground" dateTime={notice.createdAt}>
          {date.format(new Date(notice.createdAt))}
        </time>
        {notice.status === "unread" ? (
          <StatusChip size="sm" variant="info" word={t("notifications.centre.unread")} />
        ) : (
          <StatusChip
            size="sm"
            tone="quiet"
            variant="neutral"
            word={t("notifications.centre.read")}
          />
        )}
      </div>
      <p className="font-medium">{t(notice.copyKey)}</p>
      {!compact && <p className="text-muted-foreground">{t(notice.bodyKey)}</p>}
      {!compact && notice.detail?.description && <p>{notice.detail.description}</p>}
      {!compact && notice.detail && (
        <Button
          variant="link"
          size="sm"
          className="px-0"
          render={<Link href={notice.detail.href} />}
        >
          {t(notice.detail.actionKey)}
        </Button>
      )}
    </div>
  );
}

function EmptyNotices({
  compact,
  unread,
}: {
  readonly compact: boolean;
  readonly unread: boolean;
}) {
  const t = useTranslations();

  if (compact)
    return <p className="text-sm text-muted-foreground">{t("notifications.centre.empty")}</p>;

  return (
    <EmptyState
      variant={unread ? "no_match" : "none_yet"}
      headingLevel="h2"
      title={unread ? t("notifications.centre.caughtUp") : t("notifications.centre.empty")}
      body={unread ? t("notifications.centre.allRead") : t("notifications.centre.emptyBody")}
      action={
        <Button variant="outline" render={<Link href={unread ? "/notifications" : "/"} />}>
          {unread ? t("notifications.centre.viewAll") : t("notifications.centre.home")}
        </Button>
      }
    />
  );
}

function NoticeList({
  compact = false,
  view,
}: {
  readonly compact?: boolean;
  readonly view: "all" | "unread";
}) {
  const t = useTranslations();
  const locale = useLocale();
  const trpc = useTRPC();
  const client = useQueryClient();
  const profile = useQuery(trpc.profile.get.queryOptions()).data;
  const date = useMemo(
    () =>
      new Intl.DateTimeFormat(profile?.locale ?? locale, {
        dateStyle: "medium",
        timeStyle: "short",
        timeZone: profile?.timezone ?? "UTC",
      }),
    [profile?.locale, profile?.timezone, locale],
  );
  const result = useNotices();
  const mark = useMutation(
    trpc.notifications.markRead.mutationOptions({
      onSuccess: () => client.invalidateQueries(trpc.notifications.list.pathFilter()),
    }),
  );
  if (result.isError)
    return (
      <LoadFailed
        message={t("notifications.centre.loadError")}
        queries={[result]}
        onRetry={() => void result.refetch()}
      />
    );
  if (result.isPending) return <Skeleton className="h-20 w-full" />;
  const groups = visibleGroups(result.data.groups, view);
  if (!groups.length) return <EmptyNotices compact={compact} unread={view === "unread"} />;
  return (
    <div className="space-y-3 text-sm">
      {mark.isError && (
        <p role="alert" className="text-danger-ink">
          {t("notifications.centre.readError")}
        </p>
      )}
      {groups.map(({ notices }) => {
        const first = notices[0];
        if (!first) return null;
        const activityIds = notices.filter((n) => n.status === "unread").map((n) => n.activityId);
        return (
          <div
            key={first.activityId}
            className={cn(
              "divide-y divide-border rounded-md border border-border bg-card",
              compact ? "px-3" : "px-4 md:px-5",
            )}
          >
            {notices.map((notice) => (
              <NoticeRow key={notice.activityId} notice={notice} date={date} compact={compact} />
            ))}
            {activityIds.length > 0 && (
              <div className="flex justify-end py-2">
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={mark.isPending}
                  onClick={() => mark.mutate({ activityIds })}
                >
                  <CheckIcon aria-hidden="true" />
                  {t("notifications.centre.mark", { count: activityIds.length })}
                </Button>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

export function NotificationsPage() {
  const t = useTranslations("notifications.centre");
  const [{ view }, setView] = useQueryStates(NOTIFICATION_PARAMS);
  return (
    <div className="mx-auto max-w-2xl space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-xl font-semibold tracking-tight">{t("heading")}</h1>
        <div className="flex gap-1">
          {(["all", "unread"] as const).map((value) => (
            <Button
              key={value}
              variant={view === value ? "default" : "ghost"}
              size="sm"
              aria-pressed={view === value}
              onClick={() => void setView({ view: value })}
            >
              {value === "all" ? t("all") : t("unread")}
            </Button>
          ))}
        </div>
      </div>
      <NoticeList view={view} />
    </div>
  );
}
