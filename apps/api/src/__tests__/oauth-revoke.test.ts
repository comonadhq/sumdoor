import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { sql } from "drizzle-orm";
import { z } from "zod";

import { createApp } from "../app";
import { appRouter } from "../trpc/routers/_app";
import { computeS256Challenge } from "../utils/pkce";
import { asServiceRole, openDatabase, OWNER_ID, serveJwks, type TestJwks } from "./harness";

const database = openDatabase();
const CLIENT_ID = `sumdoor_client_rev_${crypto.randomUUID().slice(0, 8)}`;
const REDIRECT_URI = "https://claude.ai/api/mcp/auth_callback";
const VERIFIER = "revoke_verifier_abcdefghijklmnopqrstuvwxyz_0123456789abc";
const CHALLENGE = computeS256Challenge(VERIFIER);

const REDIRECT_RESPONSE = z.object({ redirectUrl: z.string() });
const TOKEN_RESPONSE = z.object({
  access_token: z.string(),
  refresh_token: z.string(),
});

let jwks: TestJwks;
let ownerJwt: string;

beforeAll(async () => {
  jwks = await serveJwks();
  ownerJwt = await jwks.sign(OWNER_ID);
  await asServiceRole(
    database,
    sql`insert into private.oauth_clients (client_id, name, redirect_uris, scopes, registration_kind)
      values (${CLIENT_ID}, 'Revoke Test Client', array[${REDIRECT_URI}]::text[], '{profile.read}', 'dcr')`,
  );
});

afterAll(async () => {
  await asServiceRole(
    database,
    sql`delete from private.oauth_clients where client_id = ${CLIENT_ID}`,
  );
  await jwks.stop();
  await database.$client.end();
});

async function mintGrant(app: ReturnType<typeof createApp>) {
  const allow = await app.request("/oauth/authorize", {
    method: "POST",
    headers: { authorization: `Bearer ${ownerJwt}`, "content-type": "application/json" },
    body: JSON.stringify({
      client_id: CLIENT_ID,
      redirect_uri: REDIRECT_URI,
      state: "st-rev",
      code_challenge: CHALLENGE,
      code_challenge_method: "S256",
      scope: "profile.read",
      decision: "allow",
      granted_scopes: ["profile.read"],
    }),
  });
  const code =
    new URL(REDIRECT_RESPONSE.parse(await allow.json()).redirectUrl).searchParams.get("code") ?? "";
  const tok = await app.request("/oauth/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: REDIRECT_URI,
      client_id: CLIENT_ID,
      code_verifier: VERIFIER,
    }).toString(),
  });
  return TOKEN_RESPONSE.parse(await tok.json());
}

describe("POST /oauth/revoke (RFC 7009)", () => {
  test("revoking an access token immediately evicts it and blocks refresh [control:OA-revoke]", async () => {
    const app = createApp({
      database,
      env: { SUPABASE_URL: jwks.supabaseUrl },
      router: appRouter,
    });
    const tokens = await mintGrant(app);

    expect(
      (
        await app.request("/v1/profile", {
          headers: { authorization: `Bearer ${tokens.access_token}` },
        })
      ).status,
    ).toBe(200);

    const revoke = await app.request("/oauth/revoke", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        token: tokens.access_token,
        client_id: CLIENT_ID,
      }).toString(),
    });
    expect(revoke.status).toBe(200);

    expect(
      (
        await app.request("/v1/profile", {
          headers: { authorization: `Bearer ${tokens.access_token}` },
        })
      ).status,
    ).toBe(401);

    const refresh = await app.request("/oauth/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: tokens.refresh_token,
        client_id: CLIENT_ID,
      }).toString(),
    });
    expect(refresh.status).toBe(400);
  });

  test("revoking by refresh token revokes the grant, and an unknown token still answers 200", async () => {
    const app = createApp({
      database,
      env: { SUPABASE_URL: jwks.supabaseUrl },
      router: appRouter,
    });
    const tokens = await mintGrant(app);

    const revokeByRefresh = await app.request("/oauth/revoke", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token: tokens.refresh_token }).toString(),
    });
    expect(revokeByRefresh.status).toBe(200);
    expect(
      (
        await app.request("/v1/profile", {
          headers: { authorization: `Bearer ${tokens.access_token}` },
        })
      ).status,
    ).toBe(401);

    const revokeUnknown = await app.request("/oauth/revoke", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        token: "sumdoor_at_doesNotExist00000000000000000000",
      }).toString(),
    });
    expect(revokeUnknown.status).toBe(200);

    const otherTokens = await mintGrant(app);
    const wrongClientRevoke = await app.request("/oauth/revoke", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        token: otherTokens.access_token,
        client_id: "sumdoor_client_foreign",
      }).toString(),
    });
    expect(wrongClientRevoke.status).toBe(200);
    expect(
      (
        await app.request("/v1/profile", {
          headers: { authorization: `Bearer ${otherTokens.access_token}` },
        })
      ).status,
    ).toBe(200);
  });
});
