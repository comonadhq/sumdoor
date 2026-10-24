import Link from "next/link";

export default function HomePage() {
  return (
    <main className="mx-auto flex max-w-xl flex-col gap-3 px-4 py-16">
      <h1 className="font-semibold text-2xl">Nech</h1>
      <p className="text-muted-foreground">The dashboard is being built.</p>
      <Link
        href="/p4"
        className="w-fit rounded-md text-foreground underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-offset-2"
      >
        Open the P4 tokens gallery
      </Link>
    </main>
  );
}
