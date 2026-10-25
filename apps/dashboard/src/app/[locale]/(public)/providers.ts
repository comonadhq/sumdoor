import { safeNext } from "./safe-next";

export const PROVIDERS = ["google", "apple"] as const;

export type Provider = (typeof PROVIDERS)[number];

export function enabledProviders(): readonly Provider[] {
  const flags = {
    google: process.env.NEXT_PUBLIC_AUTH_GOOGLE,
    apple: process.env.NEXT_PUBLIC_AUTH_APPLE,
  } satisfies Record<Provider, string | undefined>;
  return PROVIDERS.filter((provider) => flags[provider] === "true");
}

export function providerChoice(raw: string): Provider | null {
  return enabledProviders().find((provider) => provider === raw) ?? null;
}

export function providerFailedPath(next: string | null): string {
  return `/login?${new URLSearchParams({ error: "provider_failed", next: safeNext(next) })}`;
}
