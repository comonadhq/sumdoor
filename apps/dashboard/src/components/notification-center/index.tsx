"use client";

import { Button, buttonVariants } from "@sumdoor/ui/components/button";
import { EmptyState } from "@sumdoor/ui/components/empty-state";
import { BellIcon } from "@sumdoor/ui/components/icons";
import { Popover, PopoverContent, PopoverTrigger } from "@sumdoor/ui/components/popover";
import Link from "next/link";
import { useTranslations } from "next-intl";

export function NotificationCenter() {
  const t = useTranslations();

  return (
    <Popover>
      <PopoverTrigger
        aria-label={t("shell.header.notificationsAria")}
        data-testid="notification-center-trigger"
        className={buttonVariants({ variant: "ghost", size: "icon" })}
      >
        <BellIcon aria-hidden="true" />
      </PopoverTrigger>
      <PopoverContent align="end" className="w-80 space-y-3">
        <div className="text-sm font-medium">{t("shell.notifications.heading")}</div>
        <EmptyState
          variant="none_yet"
          title={t("shell.notifications.title")}
          body={t("shell.notifications.body")}
          action={
            <Button variant="outline" size="sm" render={<Link href="/settings/notifications" />}>
              {t("settings.tabs.notifications")}
            </Button>
          }
        />
      </PopoverContent>
    </Popover>
  );
}
