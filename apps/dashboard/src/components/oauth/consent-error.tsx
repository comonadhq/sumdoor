export function ConsentError({
  title,
  detail,
}: {
  readonly title: string;
  readonly detail: string;
}) {
  return (
    <main className="mx-auto flex min-h-screen w-full max-w-sheet items-center p-4 md:p-6">
      <section className="grid w-full gap-3 rounded-md border border-border bg-card p-6 text-card-foreground">
        <h1 className="text-lg font-semibold tracking-tight">{title}</h1>
        <p
          role="alert"
          className="rounded-md border border-border bg-danger-soft p-3 text-sm text-danger-ink"
        >
          {detail}
        </p>
        <p className="text-xs text-muted-foreground">
          Close this tab or return to the application that sent you here. Nech did not redirect you.
        </p>
      </section>
    </main>
  );
}
