import { Lockup } from "@sumdoor/ui/brand";
import { StatusChip } from "@sumdoor/ui/components/status-chip";
import Link from "next/link";

export function SiteHeader() {
  return (
    <header className="border-b border-border bg-background">
      <div className="mx-auto flex h-header max-w-5xl items-center justify-between px-4 md:px-6">
        <Link
          href="/"
          aria-label="Sumdoor home"
          className="-ml-3 inline-flex items-center p-3 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
        >
          <Lockup />
        </Link>
        <StatusChip variant="info" word="Coming soon" />
      </div>
    </header>
  );
}
