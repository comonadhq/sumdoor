import { createHmac } from "node:crypto";

import { createClient } from "@supabase/supabase-js";
import { z } from "zod";

function decodeBase32(secret: string): Buffer {
  const bytes: number[] = [];
  let bits = 0;
  let value = 0;
  let padded = false;
  for (const char of secret.toUpperCase()) {
    if (char === "=") {
      padded = true;
      continue;
    }
    const digit = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567".indexOf(char);
    if (padded || digit < 0) throw new Error("Invalid Base32 TOTP secret");
    value = (value << 5) | digit;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((value >>> bits) & 0xff);
    }
  }
  if (bytes.length === 0) throw new Error("Invalid Base32 TOTP secret");
  return Buffer.from(bytes);
}

// RFC 6238 §4.2 and RFC 4226 §5.3, with the six digits that local Auth expects.
export function generateTotpCode(secret: string, nowMs: number): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(nowMs / 30_000)));
  const digest = createHmac("sha1", decodeBase32(secret)).update(counter).digest();
  const offset = digest.readUInt8(digest.length - 1) & 0x0f;
  const code = digest.readUInt32BE(offset) & 0x7fffffff;
  return String(code % 1_000_000).padStart(6, "0");
}

const localStack = z.object({
  SUPABASE_URL: z.url({ protocol: /^http$/, hostname: /^(?:127\.0\.0\.1|localhost)$/ }),
  SUPABASE_SECRET_KEY: z.string().min(1),
});

export async function signInLocalFixture(id: string) {
  const stack = localStack.parse(process.env);
  const { auth } = createClient(stack.SUPABASE_URL, stack.SUPABASE_SECRET_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const fixture = await auth.admin.getUserById(id);
  if (fixture.error) throw fixture.error;
  const email = fixture.data.user.email;
  if (!email) throw new Error("The local fixture has no email");
  const link = await auth.admin.generateLink({ type: "magiclink", email });
  if (link.error) throw link.error;
  const login = await auth.verifyOtp({
    type: "email",
    token_hash: link.data.properties.hashed_token,
  });
  if (login.error) throw login.error;
  if (login.data.session?.user.id !== id) throw new Error("Local Auth did not sign in the fixture");

  return {
    token: login.data.session.access_token,
    async enrolTotp() {
      const factor = await auth.mfa.enroll({ factorType: "totp" });
      if (factor.error) throw factor.error;
      const verified = await auth.mfa.challengeAndVerify({
        factorId: factor.data.id,
        code: generateTotpCode(factor.data.totp.secret, Date.now()),
      });
      if (verified.error) throw verified.error;
      return verified.data.access_token;
    },
  };
}
