import { RELEASED_LOCALES } from "@sumdoor/i18n";
import { parseAsString, parseAsStringLiteral } from "nuqs/server";

export const ONBOARDING_STEPS = ["home_country", "base_currency"] as const;
export type OnboardingStep = (typeof ONBOARDING_STEPS)[number];

export const onboardingStepParser = parseAsStringLiteral(ONBOARDING_STEPS);
export const onboardingNextParser = parseAsString;

const FALLBACK_ORIGIN = "https://app.sumdoor.invalid";

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

function isOnboardingPath(pathname: string): boolean {
  if (pathname === "/onboarding" || pathname.startsWith("/onboarding/")) {
    return true;
  }
  return RELEASED_LOCALES.some(
    (locale) =>
      pathname === `/${locale}/onboarding` || pathname.startsWith(`/${locale}/onboarding/`),
  );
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
    if (isOnboardingPath(parsed.pathname)) {
      return null;
    }
    return `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return null;
  }
}
