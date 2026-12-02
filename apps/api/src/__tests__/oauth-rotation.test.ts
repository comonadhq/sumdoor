import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { sql } from "drizzle-orm";
import { z } from "zod";

import { createApp } from "../app";
import { appRouter } from "../trpc/routers/_app";
import { computeS256Challenge } from "../utils/pkce";
import { asServiceRole, openDatabase, OWNER_ID, serveJwks, type TestJwks } from "./harness";

const database = openDatabase();
const CLIENT_ID = `sumdoor_client_rot_${crypto.randomUUID().slice(0, 8)}`;
const REDIRECT_URI = "https://claude.ai/api/mcp/auth_callback";
const VERIFIER = "rotation_verifier_abcdefghijklmnopqrstuvwxyz_0123456789";
const CHALLENGE = computeS256Challenge(VERIFIER);

const REDIRECT_RESPONSE = z.object({ redirectUrl: z.string() });
const TOKEN_RESPONSE = z.object({
  access_token: z.string(),
  refresh_token: z.string(),
  token_type: z.literal("Bearer"),
  expires_in: z.number(),
  scope: z.string(),
});

let jwks: TestJwks;
let ownerJwt: string;

beforeAll(async () => {
  jwks = await serveJwks();
  ownerJwt = await jwks.sign(OWNER_ID);
  await asServiceRole(
    database,
    sql`insert into private.oauth_clients (client_id, name, redirect_uris, scopes, registration_kind)
      values (${CLIENT_ID}, 'Rotation Test Client', array[${REDIRECT_URI}]::text[], '{profile.read}', 'dcr')`,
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

async function issueCode(app: ReturnType<typeof createApp>): Promise<string> {
  const res = await app.request("/oauth/authorize", {
    method: "POST",
    headers: { authorization: `Bearer ${ownerJwt}`, "content-type": "application/json" },
    body: JSON.stringify({
      client_id: CLIENT_ID,
      redirect_uri: REDIRECT_URI,
      state: "st-rot",
      code_challenge: CHALLENGE,
      code_challenge_method: "S256",
      scope: "profile.read",
      decision: "allow",
      granted_scopes: ["profile.read"],
    }),
  });
  expect(res.status).toBe(200);
  return (
    new URL(REDIRECT_RESPONSE.parse(await res.json()).redirectUrl).searchParams.get("code") ?? ""
  );
}

describe("OAuth code replay and refresh-token rotation", () => {
  test("replaying a single-use authorization code revokes every token issued from it immediately [control:OA-replay]", async () => {
    const app = createApp({
      database,
      env: { SUPABASE_URL: jwks.supabaseUrl },
      router: appRouter,
    });
    const code = await issueCode(app);

    const first = await app.request("/oauth/token", {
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
    expect(first.status).toBe(200);
    const issued = TOKEN_RESPONSE.parse(await first.json());

    const beforeReplay = await app.request("/v1/profile", {
      headers: { authorization: `Bearer ${issued.access_token}` },
    });
    expect(beforeReplay.status).toBe(200);

    const replay = await app.request("/oauth/token", {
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
    expect(replay.status).toBe(400);
    expect(await replay.json()).toMatchObject({ error: "invalid_grant" });

    const afterReplay = await app.request("/v1/profile", {
      headers: { authorization: `Bearer ${issued.access_token}` },
    });
    expect(afterReplay.status).toBe(401);
  });

  test("refresh rotation issues a new pair, revokes the old, and refresh reuse revokes both [control:OA-rotate]", async () => {
    const app = createApp({
      database,
      env: { SUPABASE_URL: jwks.supabaseUrl },
      router: appRouter,
    });
    const code = await issueCode(app);
    const initialRes = await app.request("/oauth/token", {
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
    const pair1 = TOKEN_RESPONSE.parse(await initialRes.json());

    expect(
      (
        await app.request("/v1/profile", {
          headers: { authorization: `Bearer ${pair1.access_token}` },
        })
      ).status,
    ).toBe(200);

    const rotatedRes = await app.request("/oauth/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: pair1.refresh_token,
        client_id: CLIENT_ID,
      }).toString(),
    });
    expect(rotatedRes.status).toBe(200);
    const pair2 = TOKEN_RESPONSE.parse(await rotatedRes.json());
    expect(pair2.access_token).not.toBe(pair1.access_token);
    expect(pair2.refresh_token).not.toBe(pair1.refresh_token);

    expect(
      (
        await app.request("/v1/profile", {
          headers: { authorization: `Bearer ${pair1.access_token}` },
        })
      ).status,
    ).toBe(401);
    expect(
      (
        await app.request("/v1/profile", {
          headers: { authorization: `Bearer ${pair2.access_token}` },
        })
      ).status,
    ).toBe(200);

    const reuseRes = await app.request("/oauth/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: pair1.refresh_token,
        client_id: CLIENT_ID,
      }).toString(),
    });
    expect(reuseRes.status).toBe(400);
    expect(await reuseRes.json()).toMatchObject({ error: "invalid_grant" });

    expect(
      (
        await app.request("/v1/profile", {
          headers: { authorization: `Bearer ${pair2.access_token}` },
        })
      ).status,
    ).toBe(401);
  });

  test("refresh requires client_id, supports scope narrowing, and refuses scope escalation", async () => {
    const app = createApp({
      database,
      env: { SUPABASE_URL: jwks.supabaseUrl },
      router: appRouter,
    });
    const code = await issueCode(app);
    const initialRes = await app.request("/oauth/token", {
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
    const pair1 = TOKEN_RESPONSE.parse(await initialRes.json());

    const missingClient = await app.request("/oauth/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: pair1.refresh_token,
      }).toString(),
    });
    expect(missingClient.status).toBe(400);
    expect(await missingClient.json()).toMatchObject({ error: "invalid_request" });

    const escalated = await app.request("/oauth/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: pair1.refresh_token,
        client_id: CLIENT_ID,
        scope: "profile.write",
      }).toString(),
    });
    expect(escalated.status).toBe(400);
    expect(await escalated.json()).toMatchObject({ error: "invalid_scope" });

    const narrowed = await app.request("/oauth/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: pair1.refresh_token,
        client_id: CLIENT_ID,
        scope: "profile.read",
      }).toString(),
    });
    expect(narrowed.status).toBe(200);
    expect(TOKEN_RESPONSE.parse(await narrowed.json()).scope).toBe("profile.read");
  });

  test("concurrent code replay and refresh rotation never leaves an active successor token", async () => {
    const app = createApp({
      database,
      env: { SUPABASE_URL: jwks.supabaseUrl },
      router: appRouter,
    });
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const code = await issueCode(app);
      const initialRes = await app.request("/oauth/token", {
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
      const pair1 = TOKEN_RESPONSE.parse(await initialRes.json());

      const [replayRes, rotateRes] = await Promise.all([
        app.request("/oauth/token", {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({
            grant_type: "authorization_code",
            code,
            redirect_uri: REDIRECT_URI,
            client_id: CLIENT_ID,
            code_verifier: VERIFIER,
          }).toString(),
        }),
        app.request("/oauth/token", {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({
            grant_type: "refresh_token",
            refresh_token: pair1.refresh_token,
            client_id: CLIENT_ID,
          }).toString(),
        }),
      ]);

      expect(replayRes.status).toBe(400);
      if (rotateRes.status === 200) {
        const pair2 = TOKEN_RESPONSE.parse(await rotateRes.json());
        const afterRace = await app.request("/v1/profile", {
          headers: { authorization: `Bearer ${pair2.access_token}` },
        });
        expect(afterRace.status).toBe(401);
      }

      const activeRows = await asServiceRole(
        database,
        sql`select token_hash from private.oauth_tokens
          where client_id = ${CLIENT_ID} and revoked_at is null`,
      );
      expect(activeRows).toHaveLength(0);
    }
  });
});
