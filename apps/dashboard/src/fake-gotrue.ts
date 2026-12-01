import { z } from "zod";

export const AUTH_COOKIE = "sb-127-auth-token";
export const ISSUED_SIGNATURE = "c2ln";
export const NOW = Math.floor(Date.now() / 1000);
export const USER = {
  id: "4f0b9c2e-1d7a-4e1b-9c3a-2b8d6e5f7a10",
  aud: "authenticated",
  role: "authenticated",
  email: "owner@sumdoor.localhost",
};

const StoredSession = z.object({ refresh_token: z.string() });

function base64url(value: object): string {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

export function accessToken(expiresAt: number, signature: string): string {
  const claims = { sub: USER.id, aud: USER.aud, role: USER.role, exp: expiresAt };
  return `${base64url({ alg: "HS256", typ: "JWT" })}.${base64url(claims)}.${signature}`;
}

export function session(refreshToken: string, expiresAt: number) {
  return {
    access_token: accessToken(expiresAt, ISSUED_SIGNATURE),
    refresh_token: refreshToken,
    token_type: "bearer",
    expires_in: 3600,
    expires_at: expiresAt,
    user: USER,
  };
}

export function sessionCookieValue(stored: object): string {
  return `base64-${base64url(stored)}`;
}

export function refreshTokenIn(value: string | undefined): string | null {
  if (value === undefined || !value.startsWith("base64-")) return null;
  const stored: unknown = JSON.parse(
    Buffer.from(value.slice("base64-".length), "base64url").toString(),
  );
  return StoredSession.parse(stored).refresh_token;
}
