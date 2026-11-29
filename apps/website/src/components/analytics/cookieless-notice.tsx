"use client";

import { Button } from "@nech/ui/components/button";
import { useEffect, useState } from "react";
import { OPT_OUT_EVENT } from "./posthog-config";
import { isWebsiteAnalyticsOptedOut, setWebsiteAnalyticsOptOut } from "./posthog-provider";

export function CookielessNotice() {
  const [optedOut, setOptedOut] = useState(false);

  useEffect(() => {
    const sync = () => setOptedOut(isWebsiteAnalyticsOptedOut());
    sync();
    window.addEventListener(OPT_OUT_EVENT, sync);
    return () => window.removeEventListener(OPT_OUT_EVENT, sync);
  }, []);

  if (optedOut) {
    return (
      <p className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
        <span>Visits are not counted in this browser —</span>
        <Button
          type="button"
          variant="link"
          size="chip"
          className="h-auto px-0 py-0 text-xs font-normal text-muted-foreground hover:text-foreground"
          onClick={() => {
            setWebsiteAnalyticsOptOut(false);
            setOptedOut(false);
          }}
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
        onClick={() => {
          setWebsiteAnalyticsOptOut(true);
          setOptedOut(true);
        }}
      >
        Opt out
      </Button>
    </p>
  );
}
