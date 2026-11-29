import { Wordmark } from "@nech/ui/brand";

export function SiteFooter() {
  return (
    <footer className="border-t border-border bg-background">
      <div className="mx-auto flex max-w-5xl flex-col gap-3 px-4 py-8 text-xs text-muted-foreground sm:flex-row sm:items-center sm:justify-between md:px-6">
        <Wordmark />
        <p>Comonad Limited</p>
      </div>
    </footer>
  );
}
