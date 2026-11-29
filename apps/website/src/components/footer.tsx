import { Wordmark } from "@nech/ui/brand";

export function SiteFooter() {
  return (
    <footer className="border-t border-border bg-background">
      <div className="mx-auto flex max-w-5xl flex-col gap-3 px-4 py-8 text-xs text-muted-foreground sm:flex-row sm:items-center sm:justify-between md:px-6">
        <div className="flex items-center gap-4">
          <Wordmark />
          <span className="font-mono text-xs text-muted-foreground">nech.ai</span>
        </div>
        <p>Comonad Limited · Private beta in development</p>
      </div>
    </footer>
  );
}
