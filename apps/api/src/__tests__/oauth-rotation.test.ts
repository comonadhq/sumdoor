import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";

import { sql } from "drizzle-orm";
import { z } from "zod";

import { createApp } from "../app";
import { appRouter } from "../trpc/routers/_app";
import { computeS256Challenge } from "../utils/pkce";
import {
  asServiceRole,
  loginAs,
  openDatabase,
  OWNER_ID,
  serveJwks,
  spaceIdOf,
  type TestJwks,
} from "./harness";

const database = openDatabase();
const CLIENT_ID = `sumdoor_client_rot_${crypto.randomUUID().slice(0, 8)}`;
const REDIRECT_URI = "https://claude.ai/api/mcp/auth_callback";
const MCP_RESOURCE = "https://api.sumdoor.com/mcp";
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
      values (${CLIENT_ID}, 'Rotation Test Client', array[${REDIRECT_URI}]::text[], '{profile.read,profile.write,accounts.read}', 'dcr')`,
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

async function issueCode(
  app: ReturnType<typeof createApp>,
  scopes = ["profile.read"],
  resource?: string,
): Promise<string> {
  const res = await app.request("/oauth/authorize", {
    method: "POST",
    headers: { authorization: `Bearer ${ownerJwt}`, "content-type": "application/json" },
    body: JSON.stringify({
      client_id: CLIENT_ID,
      redirect_uri: REDIRECT_URI,
      state: "st-rot",
      code_challenge: CHALLENGE,
      code_challenge_method: "S256",
      scope: scopes.join(" "),
      resource,
      decision: "allow",
      granted_scopes: scopes,
    }),
  });
  expect(res.status).toBe(200);
  return (
    new URL(REDIRECT_RESPONSE.parse(await res.json()).redirectUrl).searchParams.get("code") ?? ""
  );
}

function codeGrant(code: string) {
  return {
    grant_type: "authorization_code",
    code,
    redirect_uri: REDIRECT_URI,
    code_verifier: VERIFIER,
  };
}

function postToken(
  app: ReturnType<typeof createApp>,
  grant: Record<string, string>,
  requestId: string = crypto.randomUUID(),
) {
  return app.request("/oauth/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", "x-request-id": requestId },
    body: new URLSearchParams({ ...grant, client_id: CLIENT_ID }).toString(),
  });
}

async function expectRevokedGrant() {
  const rows = await asServiceRole(
    database,
    sql`select revoked_at from private.oauth_tokens where client_id = ${CLIENT_ID}`,
  );
  expect(rows.length).toBeGreaterThan(0);
  for (const row of rows) expect(row.revoked_at).not.toBeNull();
}

async function expectAuditedReuse(
  app: ReturnType<typeof createApp>,
  grant: Record<string, string>,
  scopes: string[],
  resource: string | null,
) {
  const requestId = crypto.randomUUID();
  const repeatId = crypto.randomUUID();
  for (const id of [requestId, repeatId]) {
    const response = await postToken(app, grant, id);
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: "invalid_grant" });
    await expectRevokedGrant();
  }
  const rows = await asServiceRole(
    database,
    sql`select * from public.activities where correlation_id in (${requestId}, ${repeatId})`,
  );
  expect(rows).toHaveLength(1);
  expect(JSON.stringify(rows)).not.toMatch(/sumdoor_(?:at|rt|code)_|[a-f0-9]{64}/);
  expect(rows[0]).toMatchObject({
    type: "oauth_token_revoked",
    band: "audit",
    priority: 4,
    space_id: await spaceIdOf(database, OWNER_ID),
    actor_kind: "agent",
    actor_id: OWNER_ID,
    door: null,
    correlation_id: requestId,
    undo: null,
    dedup_key: `${CLIENT_ID}:oauth.token_revoked`,
  });
  expect(rows[0]?.payload).toEqual({
    clientId: CLIENT_ID,
    clientName: "Rotation Test Client",
    credentialId: CLIENT_ID,
    scopes,
    resource,
  });
}

describe("OAuth code replay and refresh-token rotation", () => {
  test("replaying a single-use authorization code revokes every token issued from it immediately [control:OA-replay]", async () => {
    const app = createApp({
      database,
      env: { SUPABASE_URL: jwks.supabaseUrl },
      router: appRouter,
    });
    const grant = codeGrant(await issueCode(app, ["profile.write", "profile.read"], MCP_RESOURCE));
    const first = await postToken(app, grant);
    expect(first.status).toBe(200);
    const issued = TOKEN_RESPONSE.parse(await first.json());
    const secondCode = await issueCode(
      app,
      ["profile.read", "accounts.read"],
      "https://api.sumdoor.com/v1",
    );
    expect((await postToken(app, codeGrant(secondCode))).status).toBe(200);

    const beforeReplay = await app.request("/v1/profile", {
      headers: { authorization: `Bearer ${issued.access_token}` },
    });
    expect(beforeReplay.status).toBe(200);

    await expectAuditedReuse(app, grant, ["accounts.read", "profile.read", "profile.write"], null);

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
    const code = await issueCode(app, ["profile.read", "profile.write"], MCP_RESOURCE);
    const initialRes = await postToken(app, codeGrant(code));
    const pair1 = TOKEN_RESPONSE.parse(await initialRes.json());

    expect(
      (
        await app.request("/v1/profile", {
          headers: { authorization: `Bearer ${pair1.access_token}` },
        })
      ).status,
    ).toBe(200);

    const grant = { grant_type: "refresh_token", refresh_token: pair1.refresh_token };
    const rotatedRes = await postToken(app, { ...grant, scope: "profile.read" });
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

    await expectAuditedReuse(app, grant, ["profile.read"], MCP_RESOURCE);

    expect(
      (
        await app.request("/v1/profile", {
          headers: { authorization: `Bearer ${pair2.access_token}` },
        })
      ).status,
    ).toBe(401);
  });

  test.each(["authorization_code", "refresh_token"])(
    "a refused audit write leaves the grant revoked and the %s replay response unchanged",
    async (grantType) => {
      const app = createApp({
        database,
        env: { SUPABASE_URL: jwks.supabaseUrl },
        router: appRouter,
      });
      const code = codeGrant(await issueCode(app));
      const first = await postToken(app, code);
      const issued = TOKEN_RESPONSE.parse(await first.json());
      const grant =
        grantType === "authorization_code"
          ? code
          : { grant_type: grantType, refresh_token: issued.refresh_token };
      if (grantType === "refresh_token") expect((await postToken(app, grant)).status).toBe(200);
      const maintenance = openDatabase(loginAs("postgres", "postgres"));
      const errors = spyOn(console, "error").mockImplementation(() => {});
      try {
        await maintenance.execute(sql`alter table public.activities add constraint refuse_replay_audit
        check (correlation_id <> 'oauth-replay-refused') not valid`);
        const response = await postToken(app, grant, "oauth-replay-refused");
        expect(response.status).toBe(400);
        expect(await response.json()).toMatchObject({ error: "invalid_grant" });
        await expectRevokedGrant();
        expect(errors).toHaveBeenCalledWith(
          expect.stringContaining('"event":"activity_emit_failed"'),
        );
      } finally {
        errors.mockRestore();
        await maintenance.execute(
          sql`alter table public.activities drop constraint if exists refuse_replay_audit`,
        );
        await maintenance.$client.end();
      }
    },
  );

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
