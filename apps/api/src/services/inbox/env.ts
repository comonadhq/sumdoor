import { z } from "zod";

const signingKey = z.base64().min(1);

export function inboundKeys(secret: string | undefined): Buffer[] {
  if (!secret?.trim()) return [];
  const keys: Buffer[] = [];
  for (const value of secret.split(",")) {
    const part = value.trim();
    if (!part.startsWith("whsec_")) return [];
    const encoded = signingKey.safeParse(part.slice("whsec_".length));
    if (!encoded.success) return [];
    keys.push(Buffer.from(encoded.data, "base64"));
  }
  return keys;
}
