import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

// Source: ADR 0006 D8 & ADR 0011 D3 (PKCE S256, 16-byte state, HTML-escaped callback echoes).
export function generateCodeVerifier(): string {
  return randomBytes(32).toString("base64url");
}

export function deriveCodeChallenge(verifier: string): string {
  return createHash("sha256").update(verifier).digest("base64url");
}

export function generateState(): string {
  return randomBytes(16).toString("base64url");
}

export function safeEqualString(left: string, right: string): boolean {
  const leftDigest = createHash("sha256").update(left).digest();
  const rightDigest = createHash("sha256").update(right).digest();
  return timingSafeEqual(leftDigest, rightDigest);
}

export function escapeHtml(input: string): string {
  return input
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}
