import { HydrateClient, prefetch, trpc } from "../../../trpc/server";
import { SignedInEmail } from "./signed-in-email";

export default async function HomePage() {
  await prefetch(trpc.profile.get.queryOptions());
  return (
    <main>
      <h1>Nech</h1>
      <p>The dashboard is being built.</p>
      <HydrateClient>
        <SignedInEmail />
      </HydrateClient>
    </main>
  );
}
