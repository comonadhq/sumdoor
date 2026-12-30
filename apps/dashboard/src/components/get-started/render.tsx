import { cache } from "react";

import { HydrateClient, prefetch, trpc } from "../../trpc/server";
import { Checklist } from "./checklist";
import { OptionalStep, type StepProps } from "./optional-step";

const prefetchProgress = cache(() => prefetch(trpc.onboarding.get.queryOptions()));

export async function renderOptionalStep(step: StepProps) {
  await Promise.all([
    prefetchProgress(),
    step.id === "inbox_address" ? prefetch(trpc.inbox.address.queryOptions()) : undefined,
  ]);
  return (
    <HydrateClient>
      <OptionalStep {...step} />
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
