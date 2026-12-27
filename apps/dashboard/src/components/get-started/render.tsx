import { cache } from "react";

import { HydrateClient, prefetch, trpc } from "../../trpc/server";
import { Checklist } from "./checklist";
import { OptionalStep } from "./optional-step";

const prefetchProgress = cache(() => prefetch(trpc.onboarding.get.queryOptions()));

export async function renderOptionalStep(id: "first_data" | "ai_client") {
  await prefetchProgress();
  return (
    <HydrateClient>
      <OptionalStep id={id} />
    </HydrateClient>
  );
}

export async function renderChecklist() {
  await prefetchProgress();
  return (
    <HydrateClient>
      <Checklist />
    </HydrateClient>
  );
}
