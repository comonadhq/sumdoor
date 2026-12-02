import { redirect } from "next/navigation";

import { fetchProfile } from "../../trpc/server";
import { sanitizeOnboardingNext } from "../search-params/onboarding";

export type ServerProfile = Awaited<ReturnType<typeof fetchProfile>>;

export function resolveOnboardingRedirect({
  onboardedAt,
  nextPath,
  origin,
}: {
  readonly onboardedAt: string | null;
  readonly nextPath?: string | null;
  readonly origin?: string;
}): string | null {
  if (onboardedAt !== null) return null;
  const safeNext = sanitizeOnboardingNext(nextPath, origin);
  if (safeNext === null || safeNext === "/") {
    return "/onboarding";
  }
  const params = new URLSearchParams({ next: safeNext });
  return `/onboarding?${params.toString()}`;
}

export async function requireOnboarded(nextPath?: string | null): Promise<ServerProfile> {
  const profile = await fetchProfile();
  const target = resolveOnboardingRedirect({
    onboardedAt: profile.onboardedAt,
    nextPath,
  });
  if (target !== null) {
    redirect(target);
  }
  return profile;
}
