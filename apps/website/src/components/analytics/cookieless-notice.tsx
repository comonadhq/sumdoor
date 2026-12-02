"use client";

import { Button } from "@sumdoor/ui/components/button";
import { useSyncExternalStore } from "react";

import {
  isWebsiteAnalyticsOptedOut,
  setWebsiteAnalyticsOptOut,
  websiteOptOutStore,
} from "./posthog-provider";

const subscribeOptOut = (onStoreChange: () => void) =>
  websiteOptOutStore.subscribe(() => {
    onStoreChange();
  });

export function CookielessNotice() {
  const optedOut = useSyncExternalStore(subscribeOptOut, isWebsiteAnalyticsOptedOut, () => false);

  if (optedOut) {
    return (
      <p className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
        <span>Visits are not counted in this browser —</span>
        <Button
          type="button"
          variant="link"
          size="chip"
          className="h-auto px-0 py-0 text-xs font-normal text-muted-foreground hover:text-foreground"
          onClick={() => setWebsiteAnalyticsOptOut(false)}
        >
          Allow cookieless count
        </Button>
      </p>
    );
  }

  return (
    <p className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
      <span>We count visits without cookies —</span>
      <Button
        type="button"
        variant="link"
        size="chip"
        className="h-auto px-0 py-0 text-xs font-normal text-muted-foreground hover:text-foreground"
        onClick={() => setWebsiteAnalyticsOptOut(true)}
      >
        Opt out
      </Button>
    </p>
  );
}
