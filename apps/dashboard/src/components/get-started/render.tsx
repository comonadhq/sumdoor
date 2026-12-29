import { cache } from "react";

import { HydrateClient, prefetch, trpc } from "../../trpc/server";
import { Checklist } from "./checklist";
import { OptionalStep, type StepProps } from "./optional-step";

const prefetchProgress = cache(() => prefetch(trpc.onboarding.get.queryOptions()));

export async function renderOptionalStep(id: StepProps["id"]) {
  await Promise.all([
    prefetchProgress(),
    id === "inbox_address" ? prefetch(trpc.inbox.address.queryOptions()) : undefined,
  ]);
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
