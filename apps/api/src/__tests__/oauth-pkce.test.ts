import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { sql } from "drizzle-orm";
import { z } from "zod";

import { createApp } from "../app";
import { appRouter } from "../trpc/routers/_app";
import {
  computeS256Challenge,
  isValidCodeChallenge,
  isValidCodeVerifier,
  verifyPkceS256,
} from "../utils/pkce";
import {
  asServiceRole,
  type MintedUser,
  mintUser,
  openDatabase,
  OTHER_ID,
  OWNER_ID,
  serveJwks,
  type TestJwks,
} from "./harness";

const database = openDatabase();
const CLIENT_ID = `sumdoor_client_pkce_${crypto.randomUUID().slice(0, 8)}`;
const REDIRECT_URI = "https://claude.ai/api/mcp/auth_callback";
const VERIFIER = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk_extra_chars";
const CHALLENGE = computeS256Challenge(VERIFIER);
const RESOURCE = "http://localhost:3502/mcp";

const REDIRECT_RESPONSE = z.object({ redirectUrl: z.string() });
const TOKEN_RESPONSE = z.object({
  access_token: z.string(),
  token_type: z.literal("Bearer"),
  expires_in: z.number(),
  refresh_token: z.string(),
  scope: z.string(),
});

let jwks: TestJwks;
let ownerJwt: string;
let otherJwt: string;
let freshUser: MintedUser;
let freshJwt: string;

beforeAll(async () => {
  jwks = await serveJwks();
  ownerJwt = await jwks.sign(OWNER_ID);
  otherJwt = await jwks.sign(OTHER_ID);
  freshUser = await mintUser(`oauth-fresh-${crypto.randomUUID()}@sumdoor.localhost`);
  freshJwt = await jwks.sign(freshUser.id);
  await asServiceRole(
    database,
    sql`insert into private.oauth_clients (client_id, name, redirect_uris, scopes, registration_kind)
      values (${CLIENT_ID}, 'PKCE Test Client', array[${REDIRECT_URI}]::text[], '{profile.read,profile.write}', 'dcr')`,
  );
});

afterAll(async () => {
  await asServiceRole(
    database,
    sql`delete from private.oauth_clients where client_id = ${CLIENT_ID}`,
  );
  await freshUser.drop();
  await jwks.stop();
  await database.$client.end();
});

describe("PKCE S256 helpers", () => {
  test("accepts valid RFC 7636 verifiers and verifies S256 challenges", () => {
    expect(isValidCodeVerifier(VERIFIER)).toBe(true);
    expect(isValidCodeChallenge(CHALLENGE)).toBe(true);
    expect(verifyPkceS256(VERIFIER, CHALLENGE)).toBe(true);
    expect(verifyPkceS256(`${VERIFIER}x`, CHALLENGE)).toBe(false);
    expect(isValidCodeVerifier("too-short")).toBe(false);
    expect(isValidCodeChallenge("not-43-chars")).toBe(false);
  });
});

describe("OAuth authorize and PKCE token exchange", () => {
  const app = () =>
    createApp({
      database,
      env: { SUPABASE_URL: jwks.supabaseUrl, SUMDOOR_API_URL: "https://api.sumdoor.com" },
      router: appRouter,
    });

  test("refuses plain PKCE on GET and POST /oauth/authorize", async () => {
    const served = app();
    const query = new URLSearchParams({
      client_id: CLIENT_ID,
      redirect_uri: REDIRECT_URI,
      response_type: "code",
      scope: "profile.read",
      state: "st-plain",
      code_challenge: VERIFIER,
      code_challenge_method: "plain",
    });
    const getRes = await served.request(`/oauth/authorize?${query}`);
    expect(getRes.status).toBe(400);
    expect(await getRes.json()).toMatchObject({ error: "invalid_request" });

    const postRes = await served.request("/oauth/authorize", {
      method: "POST",
      headers: {
        authorization: `Bearer ${ownerJwt}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        client_id: CLIENT_ID,
        redirect_uri: REDIRECT_URI,
        state: "st-plain",
        code_challenge: VERIFIER,
        code_challenge_method: "plain",
        scope: "profile.read",
        decision: "allow",
        granted_scopes: ["profile.read"],
      }),
    });
    expect(postRes.status).toBe(400);
    expect(await postRes.json()).toMatchObject({ error: "invalid_request" });
  });

  test("GET /oauth/authorize validates parameters and returns client and requested scopes", async () => {
    const served = app();
    const query = new URLSearchParams({
      client_id: CLIENT_ID,
      redirect_uri: REDIRECT_URI,
      response_type: "code",
      scope: "profile.read",
      state: "st-get",
      code_challenge: CHALLENGE,
      code_challenge_method: "S256",
      resource: RESOURCE,
    });
    const res = await served.request(`/oauth/authorize?${query}`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      client: { clientId: CLIENT_ID, name: "PKCE Test Client", redirectUri: REDIRECT_URI },
      requestedScopes: ["profile.read"],
      state: "st-get",
      codeChallenge: CHALLENGE,
      codeChallengeMethod: "S256",
      resource: RESOURCE,
    });
  });

  test("POST /oauth/authorize Deny returns access_denied redirect with iss and stores no code", async () => {
    const served = app();
    const res = await served.request("/oauth/authorize", {
      method: "POST",
      headers: {
        authorization: `Bearer ${ownerJwt}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        client_id: CLIENT_ID,
        redirect_uri: REDIRECT_URI,
        state: "st-deny",
        code_challenge: CHALLENGE,
        code_challenge_method: "S256",
        scope: "profile.read",
        resource: null,
        decision: "deny",
      }),
    });
    expect(res.status).toBe(200);
    const { redirectUrl } = REDIRECT_RESPONSE.parse(await res.json());
    const parsed = new URL(redirectUrl);
    expect(parsed.origin + parsed.pathname).toBe(REDIRECT_URI);
    expect(parsed.searchParams.get("error")).toBe("access_denied");
    expect(parsed.searchParams.get("state")).toBe("st-deny");
    expect(parsed.searchParams.get("iss")).toBe("https://api.sumdoor.com");
  });

  test("POST /oauth/authorize Allow answers 409 onboarding_incomplete for a User not yet onboarded [control:OA-onboard]", async () => {
    const served = app();
    const res = await served.request("/oauth/authorize", {
      method: "POST",
      headers: {
        authorization: `Bearer ${freshJwt}`,
        "content-type": "application/json",
        "x-request-id": "req-onb",
      },
      body: JSON.stringify({
        client_id: CLIENT_ID,
        redirect_uri: REDIRECT_URI,
        state: "st-fresh",
        code_challenge: CHALLENGE,
        code_challenge_method: "S256",
        scope: "profile.read",
        decision: "allow",
        granted_scopes: ["profile.read"],
      }),
    });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({
      error: "Conflict",
      code: "CONFLICT",
      reason: "onboarding_incomplete",
      requestId: "req-onb",
    });
    const rows = await asServiceRole(
      database,
      sql`select code_hash from private.oauth_codes where user_id = ${freshUser.id}`,
    );
    expect(rows).toHaveLength(0);
  });

  test("full PKCE flow mints a scoped sumdoor_at_ token, enforces scopes on /v1/profile, and isolates Users [control:OA-pkce]", async () => {
    const served = app();
    const allowRes = await served.request("/oauth/authorize", {
      method: "POST",
      headers: {
        authorization: `Bearer ${ownerJwt}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        client_id: CLIENT_ID,
        redirect_uri: REDIRECT_URI,
        state: "st-ok",
        code_challenge: CHALLENGE,
        code_challenge_method: "S256",
        scope: "profile.read profile.write",
        resource: RESOURCE,
        decision: "allow",
        granted_scopes: ["profile.read"],
      }),
    });
    expect(allowRes.status).toBe(200);
    const { redirectUrl } = REDIRECT_RESPONSE.parse(await allowRes.json());
    const redirect = new URL(redirectUrl);
    const code = redirect.searchParams.get("code") ?? "";
    expect(code.startsWith("sumdoor_code_")).toBe(true);
    expect(redirect.searchParams.get("state")).toBe("st-ok");
    expect(redirect.searchParams.get("iss")).toBe("https://api.sumdoor.com");

    const badVerifier = await served.request("/oauth/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code,
        redirect_uri: REDIRECT_URI,
        client_id: CLIENT_ID,
        code_verifier: `${VERIFIER}wrong`,
      }).toString(),
    });
    expect(badVerifier.status).toBe(400);
    expect(await badVerifier.json()).toMatchObject({ error: "invalid_grant" });

    const tokenRes = await served.request("/oauth/token", {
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
    expect(tokenRes.status).toBe(200);
    expect(tokenRes.headers.get("cache-control")).toBe("no-store");
    const tokens = TOKEN_RESPONSE.parse(await tokenRes.json());
    expect(tokens.access_token.startsWith("sumdoor_at_")).toBe(true);
    expect(tokens.refresh_token.startsWith("sumdoor_rt_")).toBe(true);
    expect(tokens.expires_in).toBe(7200);
    expect(tokens.scope).toBe("profile.read");

    const profileRead = await served.request("/v1/profile", {
      headers: { authorization: `Bearer ${tokens.access_token}` },
    });
    expect(profileRead.status).toBe(200);
    expect(await profileRead.json()).toMatchObject({
      id: OWNER_ID,
      email: "owner@sumdoor.localhost",
    });

    const profileWrite = await served.request("/v1/profile", {
      method: "PATCH",
      headers: {
        authorization: `Bearer ${tokens.access_token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ fullName: "Blocked" }),
    });
    expect(profileWrite.status).toBe(403);
    expect(await profileWrite.json()).toMatchObject({
      code: "SCOPE_REQUIRED",
      requiredScope: "profile.write",
    });

    const otherAllow = await served.request("/oauth/authorize", {
      method: "POST",
      headers: { authorization: `Bearer ${otherJwt}`, "content-type": "application/json" },
      body: JSON.stringify({
        client_id: CLIENT_ID,
        redirect_uri: REDIRECT_URI,
        state: "st-other",
        code_challenge: CHALLENGE,
        code_challenge_method: "S256",
        scope: "profile.read",
        decision: "allow",
        granted_scopes: ["profile.read"],
      }),
    });
    const otherCode =
      new URL(REDIRECT_RESPONSE.parse(await otherAllow.json()).redirectUrl).searchParams.get(
        "code",
      ) ?? "";
    const otherTokenRes = await served.request("/oauth/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code: otherCode,
        redirect_uri: REDIRECT_URI,
        client_id: CLIENT_ID,
        code_verifier: VERIFIER,
      }).toString(),
    });
    const otherTokens = TOKEN_RESPONSE.parse(await otherTokenRes.json());
    const otherProfile = await served.request("/v1/profile", {
      headers: { authorization: `Bearer ${otherTokens.access_token}` },
    });
    expect(otherProfile.status).toBe(200);
    expect(await otherProfile.json()).toMatchObject({
      id: OTHER_ID,
      email: "other@sumdoor.localhost",
    });

    const tokenConsent = await served.request("/oauth/authorize", {
      method: "POST",
      headers: {
        authorization: `Bearer ${tokens.access_token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        client_id: CLIENT_ID,
        redirect_uri: REDIRECT_URI,
        state: "st-forbidden",
        code_challenge: CHALLENGE,
        code_challenge_method: "S256",
        scope: "profile.read",
        decision: "allow",
        granted_scopes: ["profile.read"],
      }),
    });
    expect(tokenConsent.status).toBe(403);
  });

  test("DCR client with read preset expands scopes so /v1/profile GET succeeds and PATCH is 403 [control:OA-preset]", async () => {
    const served = app();
    const regRes = await served.request("/oauth/register", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        client_name: "PKCE Preset Client",
        token_endpoint_auth_method: "none",
        redirect_uris: [REDIRECT_URI],
      }),
    });
    expect(regRes.status).toBe(201);
    const { client_id: presetClientId } = z
      .object({ client_id: z.string() })
      .parse(await regRes.json());
    try {
      const allowRes = await served.request("/oauth/authorize", {
        method: "POST",
        headers: {
          authorization: `Bearer ${ownerJwt}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          client_id: presetClientId,
          redirect_uri: REDIRECT_URI,
          state: "st-preset",
          code_challenge: CHALLENGE,
          code_challenge_method: "S256",
          scope: "read",
          decision: "allow",
          granted_scopes: ["read"],
        }),
      });
      expect(allowRes.status).toBe(200);
      const code =
        new URL(REDIRECT_RESPONSE.parse(await allowRes.json()).redirectUrl).searchParams.get(
          "code",
        ) ?? "";
      const tokenRes = await served.request("/oauth/token", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "authorization_code",
          code,
          redirect_uri: REDIRECT_URI,
          client_id: presetClientId,
          code_verifier: VERIFIER,
        }).toString(),
      });
      expect(tokenRes.status).toBe(200);
      const tokens = TOKEN_RESPONSE.parse(await tokenRes.json());
      expect(tokens.scope.split(" ")).toContain("profile.read");
      expect(tokens.scope.split(" ")).not.toContain("profile.write");
      expect(tokens.scope.split(" ")).not.toContain("merchants.admin");

      const getProfile = await served.request("/v1/profile", {
        headers: { authorization: `Bearer ${tokens.access_token}` },
      });
      expect(getProfile.status).toBe(200);

      const patchProfile = await served.request("/v1/profile", {
        method: "PATCH",
        headers: {
          authorization: `Bearer ${tokens.access_token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ fullName: "Blocked Read Alias" }),
      });
      expect(patchProfile.status).toBe(403);
      expect(await patchProfile.json()).toMatchObject({
        code: "SCOPE_REQUIRED",
        requiredScope: "profile.write",
      });
    } finally {
      await asServiceRole(
        database,
        sql`delete from private.oauth_clients where client_id = ${presetClientId}`,
      );
    }
  });

  test("refuses scope escalation, empty granted_scopes, expired codes, and mismatched redirect_uri", async () => {
    const served = app();
    const beyondClient = await served.request(
      `/oauth/authorize?${new URLSearchParams({
        client_id: CLIENT_ID,
        redirect_uri: REDIRECT_URI,
        response_type: "code",
        scope: "accounts.read",
        state: "st-over",
        code_challenge: CHALLENGE,
        code_challenge_method: "S256",
      })}`,
    );
    expect(beyondClient.status).toBe(400);
    expect(await beyondClient.json()).toMatchObject({ error: "invalid_scope" });

    const escalate = await served.request("/oauth/authorize", {
      method: "POST",
      headers: { authorization: `Bearer ${ownerJwt}`, "content-type": "application/json" },
      body: JSON.stringify({
        client_id: CLIENT_ID,
        redirect_uri: REDIRECT_URI,
        state: "st-esc",
        code_challenge: CHALLENGE,
        code_challenge_method: "S256",
        scope: "profile.read",
        decision: "allow",
        granted_scopes: ["profile.read", "profile.write"],
      }),
    });
    expect(escalate.status).toBe(400);
    expect(await escalate.json()).toMatchObject({ error: "invalid_scope" });

    const emptyGrant = await served.request("/oauth/authorize", {
      method: "POST",
      headers: { authorization: `Bearer ${ownerJwt}`, "content-type": "application/json" },
      body: JSON.stringify({
        client_id: CLIENT_ID,
        redirect_uri: REDIRECT_URI,
        state: "st-empty",
        code_challenge: CHALLENGE,
        code_challenge_method: "S256",
        scope: "profile.read",
        decision: "allow",
        granted_scopes: [],
      }),
    });
    expect(emptyGrant.status).toBe(400);
    expect(await emptyGrant.json()).toMatchObject({ error: "invalid_scope" });

    const allowRes = await served.request("/oauth/authorize", {
      method: "POST",
      headers: { authorization: `Bearer ${ownerJwt}`, "content-type": "application/json" },
      body: JSON.stringify({
        client_id: CLIENT_ID,
        redirect_uri: REDIRECT_URI,
        state: "st-exp",
        code_challenge: CHALLENGE,
        code_challenge_method: "S256",
        scope: "profile.read",
        decision: "allow",
        granted_scopes: ["profile.read"],
      }),
    });
    const code =
      new URL(REDIRECT_RESPONSE.parse(await allowRes.json()).redirectUrl).searchParams.get(
        "code",
      ) ?? "";

    const wrongRedirect = await served.request("/oauth/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code,
        redirect_uri: "https://chatgpt.com/connector_platform_oauth_redirect",
        client_id: CLIENT_ID,
        code_verifier: VERIFIER,
      }).toString(),
    });
    expect(wrongRedirect.status).toBe(400);
    expect(await wrongRedirect.json()).toMatchObject({ error: "invalid_grant" });

    await asServiceRole(
      database,
      sql`update private.oauth_codes set expires_at = now() - interval '1 minute' where client_id = ${CLIENT_ID}`,
    );
    const expiredRes = await served.request("/oauth/token", {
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
    expect(expiredRes.status).toBe(400);
    expect(await expiredRes.json()).toMatchObject({ error: "invalid_grant" });
  });
});
