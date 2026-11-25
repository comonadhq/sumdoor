"use client";

import { Button } from "@nech/ui/components/button";
import { EmptyState } from "@nech/ui/components/empty-state";
import { BellIcon } from "@nech/ui/components/icons";
import { Popover, PopoverContent, PopoverTrigger } from "@nech/ui/components/popover";
import Link from "next/link";
import { useTranslations } from "next-intl";

export function NotificationCenter() {
  const t = useTranslations();

  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label={t("shell.header.notificationsAria")}
          data-slot="notification-center-trigger"
        >
          <BellIcon aria-hidden="true" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-80 space-y-3">
        <div className="text-sm font-medium">{t("shell.notifications.heading")}</div>
        <EmptyState
          variant="none_yet"
          title={t("shell.notifications.title")}
          body={t("shell.notifications.body")}
          action={
            <Button asChild variant="outline" size="sm">
              <Link href="/settings/notifications">{t("settings.tabs.notifications")}</Link>
            </Button>
          }
        />
      </PopoverContent>
    </Popover>
  );
}
