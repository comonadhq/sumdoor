import { parseAsString, parseAsStringLiteral } from "nuqs/server";

export const ONBOARDING_STEPS = ["home_country", "base_currency"] as const;
export type OnboardingStep = (typeof ONBOARDING_STEPS)[number];

export const onboardingStepParser = parseAsStringLiteral(ONBOARDING_STEPS);
export const onboardingNextParser = parseAsString;

const FALLBACK_ORIGIN = "https://app.nech.invalid";

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

export function sanitizeOnboardingNext(
  raw: string | null | undefined,
  origin: string = FALLBACK_ORIGIN,
): string | null {
  if (raw === null || raw === undefined) return null;
  const value = raw.trim();
  if (value === "" || !value.startsWith("/") || value.startsWith("//") || value.startsWith("/\\")) {
    return null;
  }
  if (hasControlChar(value)) return null;
  try {
    const parsed = new URL(value, origin);
    if (parsed.origin !== new URL(origin).origin) return null;
    if (parsed.pathname === "/onboarding" || parsed.pathname.startsWith("/onboarding/")) {
      return null;
    }
    return `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return null;
  }
}
