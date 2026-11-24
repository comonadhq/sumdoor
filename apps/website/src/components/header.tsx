import { Lockup } from "@nech/ui/brand";
import Link from "next/link";

export function SiteHeader() {
  return (
    <header className="border-b border-border bg-background">
      <div className="mx-auto flex h-header max-w-5xl items-center justify-between px-4 md:px-6">
        <Link
          href="/"
          aria-label="Nech home"
          className="inline-flex items-center p-3 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
        >
          <Lockup />
        </Link>
      </div>
    </header>
  );
}
