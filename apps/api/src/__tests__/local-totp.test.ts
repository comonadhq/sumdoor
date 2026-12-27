import { afterAll, expect, test } from "bun:test";

import { generateTotpCode } from "@sumdoor/supabase/test/totp";
import { decodeJwt } from "jose";

import { createApp } from "../app";
import { router, superAdminProcedure } from "../trpc/init";
import { openDatabase } from "./harness";
import { withLocalTotpUser } from "./local-totp";

const database = openDatabase();
afterAll(() => database.$client.end());

const app = createApp({
  database,
  env: {
    SUPABASE_URL: process.env.SUPABASE_URL,
    INTERNAL_API_KEY: "test-internal-key",
    SUMDOOR_ENCRYPTION_KEY: "test-encryption-key",
  },
  router: router({
    governance: superAdminProcedure("governance").query(({ ctx }) => ctx.principal.userId),
  }),
});

async function governance(token: string) {
  const response = await app.request("/trpc/governance", {
    headers: { authorization: `Bearer ${token}` },
  });
  return { status: response.status, body: await response.json() };
}

const refused = {
  status: 403,
  body: { error: { json: { data: { code: "CAPABILITY_REQUIRED" } } } },
};

test("[control:T45-code] RFC 6238 SHA-1 vectors give six digits including leading zeroes", () => {
  const secret = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";
  expect(generateTotpCode(secret, 59_000)).toBe("287082");
  expect(generateTotpCode(secret, 1_111_111_109_000)).toBe("081804");
});

test("[control:T45-padding] Base32 padding cannot replace the secret or separate its digits", () => {
  expect(generateTotpCode("MZXW6===", 59_000)).toBe("398408");
  expect(() => generateTotpCode("======", 59_000)).toThrow("Invalid Base32 TOTP secret");
  expect(() => generateTotpCode("MZ=XW6", 59_000)).toThrow("Invalid Base32 TOTP secret");
});

test("[control:T45-admin] governance refuses a Platform Admin at AAL1 and admits their verified AAL2 session", async () => {
  await withLocalTotpUser("governance", async ({ id, token, enrolTotp }) => {
    expect(decodeJwt(token)).toMatchObject({ sub: id, aal: "aal1" });
    expect(await governance(token)).toMatchObject(refused);

    const verified = await enrolTotp();
    expect(decodeJwt(verified)).toMatchObject({ sub: id, aal: "aal2" });
    expect(await governance(verified)).toEqual({
      status: 200,
      body: { result: { data: { json: id } } },
    });
    expect(await governance(token)).toMatchObject(refused);
  });
});

test("[control:T45-user] governance refuses a User without the capability at AAL2", async () => {
  await withLocalTotpUser("user", async ({ id, enrolTotp }) => {
    const verified = await enrolTotp();
    expect(decodeJwt(verified)).toMatchObject({ sub: id, aal: "aal2" });
    expect(await governance(verified)).toMatchObject(refused);
  });
});
