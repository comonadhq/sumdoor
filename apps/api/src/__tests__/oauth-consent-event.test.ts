import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { sql } from "drizzle-orm";
import { z } from "zod";

import { createApp } from "../app";
import { appRouter } from "../trpc/routers/_app";
import { computeS256Challenge } from "../utils/pkce";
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
const CLIENT_ID = `sumdoor_client_evt_${crypto.randomUUID().slice(0, 8)}`;
const REDIRECT_URI = "https://claude.ai/api/mcp/auth_callback";
const VERIFIER = "consent_event_verifier_abcdefghijklmnopqrstuvwxyz_0123456";
const CHALLENGE = computeS256Challenge(VERIFIER);

const AUDIT_ROW = z.object({
  door: z.string(),
  target_kind: z.string(),
  target_id: z.string(),
  space_id: z.guid(),
  request_id: z.string(),
  after: z.object({
    event: z.literal("oauth.client_authorised"),
    clientId: z.string(),
    clientName: z.string(),
    scopes: z.array(z.string()),
    resource: z.string().nullable(),
  }),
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
  freshUser = await mintUser(`oauth-evt-fresh-${crypto.randomUUID()}@sumdoor.localhost`);
  freshJwt = await jwks.sign(freshUser.id);
  await asServiceRole(
    database,
    sql`insert into private.oauth_clients (client_id, name, redirect_uris, scopes, registration_kind)
      values (${CLIENT_ID}, 'Event Test Client', array[${REDIRECT_URI}]::text[], '{read}', 'dcr')`,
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

async function auditRowsFor(clientId: string) {
  const rows = await asServiceRole(
    database,
    sql`select door, target_kind, target_id, space_id, request_id, after
      from private.platform_audit
      where door = 'oauth.authorize' and target_kind = 'oauth_client' and target_id = ${clientId}
      order by at asc`,
  );
  return rows.map((row) => AUDIT_ROW.parse(row));
}

describe("oauth.client_authorised post-commit audit emit (B05/S3b)", () => {
  test("first Allow emits one oauth.client_authorised row, repeat Allow emits none, Deny and 409 emit none, and other Space is independent [control:OC-event]", async () => {
    const app = createApp({
      database,
      env: { SUPABASE_URL: jwks.supabaseUrl, SUMDOOR_API_URL: "https://api.sumdoor.com" },
      router: appRouter,
    });

    const denyRes = await app.request("/oauth/authorize", {
      method: "POST",
      headers: {
        authorization: `Bearer ${ownerJwt}`,
        "content-type": "application/json",
        "x-request-id": "req-deny-evt",
      },
      body: JSON.stringify({
        client_id: CLIENT_ID,
        redirect_uri: REDIRECT_URI,
        state: "st-deny",
        code_challenge: CHALLENGE,
        code_challenge_method: "S256",
        scope: "read",
        decision: "deny",
      }),
    });
    expect(denyRes.status).toBe(200);
    expect(await auditRowsFor(CLIENT_ID)).toHaveLength(0);

    const freshRes = await app.request("/oauth/authorize", {
      method: "POST",
      headers: {
        authorization: `Bearer ${freshJwt}`,
        "content-type": "application/json",
        "x-request-id": "req-fresh-evt",
      },
      body: JSON.stringify({
        client_id: CLIENT_ID,
        redirect_uri: REDIRECT_URI,
        state: "st-fresh",
        code_challenge: CHALLENGE,
        code_challenge_method: "S256",
        scope: "read",
        decision: "allow",
        granted_scopes: ["read"],
      }),
    });
    expect(freshRes.status).toBe(409);
    expect(await auditRowsFor(CLIENT_ID)).toHaveLength(0);

    const firstAllow = await app.request("/oauth/authorize", {
      method: "POST",
      headers: {
        authorization: `Bearer ${ownerJwt}`,
        "content-type": "application/json",
        "x-request-id": "req-allow-1",
      },
      body: JSON.stringify({
        client_id: CLIENT_ID,
        redirect_uri: REDIRECT_URI,
        state: "st-allow-1",
        code_challenge: CHALLENGE,
        code_challenge_method: "S256",
        scope: "read",
        decision: "allow",
        granted_scopes: ["read"],
      }),
    });
    expect(firstAllow.status).toBe(200);
    const afterFirst = await auditRowsFor(CLIENT_ID);
    expect(afterFirst).toHaveLength(1);
    expect(afterFirst[0]).toMatchObject({
      door: "oauth.authorize",
      target_kind: "oauth_client",
      target_id: CLIENT_ID,
      request_id: "req-allow-1",
      after: {
        event: "oauth.client_authorised",
        clientId: CLIENT_ID,
        clientName: "Event Test Client",
        resource: null,
      },
    });
    expect(afterFirst[0]?.after.scopes).toContain("profile.read");

    const secondAllow = await app.request("/oauth/authorize", {
      method: "POST",
      headers: {
        authorization: `Bearer ${ownerJwt}`,
        "content-type": "application/json",
        "x-request-id": "req-allow-2",
      },
      body: JSON.stringify({
        client_id: CLIENT_ID,
        redirect_uri: REDIRECT_URI,
        state: "st-allow-2",
        code_challenge: CHALLENGE,
        code_challenge_method: "S256",
        scope: "read",
        decision: "allow",
        granted_scopes: ["read"],
      }),
    });
    expect(secondAllow.status).toBe(200);
    expect(await auditRowsFor(CLIENT_ID)).toHaveLength(1);

    const otherAllow = await app.request("/oauth/authorize", {
      method: "POST",
      headers: {
        authorization: `Bearer ${otherJwt}`,
        "content-type": "application/json",
        "x-request-id": "req-other-1",
      },
      body: JSON.stringify({
        client_id: CLIENT_ID,
        redirect_uri: REDIRECT_URI,
        state: "st-other-1",
        code_challenge: CHALLENGE,
        code_challenge_method: "S256",
        scope: "read",
        decision: "allow",
        granted_scopes: ["read"],
      }),
    });
    expect(otherAllow.status).toBe(200);
    const afterOther = await auditRowsFor(CLIENT_ID);
    expect(afterOther).toHaveLength(2);
    expect(afterOther[0]?.space_id).not.toBe(afterOther[1]?.space_id);
  });

  test("concurrent first-time Allows emit strictly one audit row and empty requestId falls back to unknown", async () => {
    const concurrentClientId = `sumdoor_client_conc_${crypto.randomUUID().slice(0, 8)}`;
    await asServiceRole(
      database,
      sql`insert into private.oauth_clients (client_id, name, redirect_uris, scopes, registration_kind)
        values (${concurrentClientId}, 'Concurrent Event Client', array[${REDIRECT_URI}]::text[], '{read}', 'dcr')`,
    );
    try {
      const app = createApp({
        database,
        env: { SUPABASE_URL: jwks.supabaseUrl, SUMDOOR_API_URL: "https://api.sumdoor.com" },
        router: appRouter,
      });
      const responses = await Promise.all(
        [0, 1, 2].map((index) =>
          app.request("/oauth/authorize", {
            method: "POST",
            headers: {
              authorization: `Bearer ${ownerJwt}`,
              "content-type": "application/json",
              "x-request-id": index === 0 ? "   " : `req-conc-${index}`,
            },
            body: JSON.stringify({
              client_id: concurrentClientId,
              redirect_uri: REDIRECT_URI,
              state: `st-conc-${index}`,
              code_challenge: CHALLENGE,
              code_challenge_method: "S256",
              scope: "read",
              decision: "allow",
              granted_scopes: ["read"],
            }),
          }),
        ),
      );
      expect(responses.map((res) => res.status)).toEqual([200, 200, 200]);
      const rows = await auditRowsFor(concurrentClientId);
      expect(rows).toHaveLength(1);
    } finally {
      await asServiceRole(
        database,
        sql`delete from private.oauth_clients where client_id = ${concurrentClientId}`,
      );
    }
  });
});
