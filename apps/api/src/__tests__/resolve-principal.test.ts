import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";

import { LOOKUP_TTL_MS } from "@sumdoor/cache";
import { type SQL, sql } from "drizzle-orm";
import {
  CompactSign,
  createLocalJWKSet,
  createRemoteJWKSet,
  type CryptoKey,
  exportJWK,
  generateKeyPair,
  type JWTVerifyGetKey,
  SignJWT,
} from "jose";

import { createPrincipalResolver } from "../api/resolve-principal";
import {
  asServiceRole,
  keepPatReadLastUsed,
  openDatabase,
  OTHER_ID,
  OWNER_ID,
  SEED_PAT_READ,
  spaceIdOf,
} from "./harness";

const database = openDatabase();
const KID = "resolve-test-key";
const CLIENT_ID = "resolve-client";
const RESOURCE = "http://localhost:3502/mcp";
const STAMP_SENTINEL = "2000-01-01T00:00:00Z";

let ownerSpace: string;
let otherSpace: string;
let signingKey: CryptoKey;
let strangerKey: CryptoKey;
let jwks: JWTVerifyGetKey;
let restorePatRead: () => Promise<unknown>;

type Fixtures = {
  readonly revokedKey: string;
  readonly expiredKey: string;
  readonly token: string;
  readonly expiredToken: string;
  readonly revokedToken: string;
};
let fixtures: Fixtures;

beforeAll(async () => {
  ownerSpace = await spaceIdOf(database, OWNER_ID);
  otherSpace = await spaceIdOf(database, OTHER_ID);
  const pair = await generateKeyPair("ES256", { extractable: true });
  signingKey = pair.privateKey;
  strangerKey = (await generateKeyPair("ES256")).privateKey;
  jwks = createLocalJWKSet({
    keys: [{ ...(await exportJWK(pair.publicKey)), kid: KID, alg: "ES256" }],
  });

  restorePatRead = await keepPatReadLastUsed(database);

  await removeFixtures();
  await asServiceRole(
    database,
    sql`insert into private.oauth_clients (client_id, name, redirect_uris, scopes, registration_kind)
      values (${CLIENT_ID}, 'Resolve fixture', '{http://127.0.0.1/callback}', '{profile.read}', 'dcr')`,
  );
  const aMinuteAgo = sql`now() - interval '1 minute'`;
  fixtures = {
    revokedKey: await mintKey("revoked", { revokedAt: aMinuteAgo }),
    expiredKey: await mintKey("expired", { expiresAt: aMinuteAgo }),
    token: await mintToken("live", {}),
    expiredToken: await mintToken("expired", { expiresAt: aMinuteAgo }),
    revokedToken: await mintToken("revoked", { revokedAt: aMinuteAgo }),
  };
});

afterAll(async () => {
  await removeFixtures();
  await restorePatRead();
  await database.$client.end();
});

async function removeFixtures() {
  await asServiceRole(database, sql`delete from private.api_keys where name like 'resolve-%'`);
  await asServiceRole(
    database,
    sql`delete from private.oauth_clients where client_id = ${CLIENT_ID}`,
  );
}

type FixtureTimes = { readonly revokedAt?: SQL; readonly expiresAt?: SQL };

async function mintKey(label: string, times: FixtureTimes): Promise<string> {
  const token = `sumdoor_pat_resolve${label}${crypto.randomUUID().replaceAll("-", "")}`;
  await asServiceRole(
    database,
    sql`insert into private.api_keys (space_id, user_id, name, hash, hint, scopes, revoked_at, expires_at)
      values (${ownerSpace}, ${OWNER_ID}, ${`resolve-${label}`},
        encode(sha256(convert_to(${token}, 'UTF8')), 'hex'), right(${token}, 4), '{profile.read}',
        ${times.revokedAt ?? sql`null`}, ${times.expiresAt ?? sql`null`})`,
  );
  return token;
}

async function mintToken(label: string, times: FixtureTimes): Promise<string> {
  const token = `sumdoor_at_resolve${label}${crypto.randomUUID().replaceAll("-", "")}`;
  await asServiceRole(
    database,
    sql`insert into private.oauth_tokens (token_hash, refresh_token_hash, client_id, user_id,
        space_id, scopes, resource, expires_at, refresh_expires_at, revoked_at)
      values (encode(sha256(convert_to(${token}, 'UTF8')), 'hex'),
        encode(sha256(convert_to(${`${token}-refresh`}, 'UTF8')), 'hex'), ${CLIENT_ID}, ${OWNER_ID},
        ${ownerSpace}, '{profile.read}', ${RESOURCE},
        ${times.expiresAt ?? sql`now() + interval '2 hours'`}, now() + interval '30 days',
        ${times.revokedAt ?? sql`null`})`,
  );
  return token;
}

const sha256Hex = (token: string) => new Bun.CryptoHasher("sha256").update(token).digest("hex");

const revoke = (name: string) =>
  asServiceRole(database, sql`update private.api_keys set revoked_at = now() where name = ${name}`);

async function keyRow(name: string) {
  const [row] = await asServiceRole(
    database,
    sql`select id, scopes, last_used_at = ${STAMP_SENTINEL}::timestamptz as sentinel,
        last_used_at is null as unset
      from private.api_keys where name = ${name}`,
  );
  return row;
}

type Signed = {
  readonly sub?: string;
  readonly audience?: string;
  readonly expiresAt?: string | number | null;
  readonly claims?: Record<string, unknown>;
  readonly key?: CryptoKey | Uint8Array;
  readonly alg?: string;
  readonly kid?: string;
  readonly crit?: readonly string[];
};

function signJwt(signed: Signed = {}): Promise<string> {
  const jwt = new SignJWT(signed.claims ?? { aal: "aal1", role: "authenticated" })
    .setProtectedHeader({
      alg: signed.alg ?? "ES256",
      kid: signed.kid ?? KID,
      ...(signed.crit === undefined ? {} : { crit: [...signed.crit], "x-unknown": true }),
    })
    .setSubject(signed.sub ?? OWNER_ID)
    .setAudience(signed.audience ?? "authenticated")
    .setIssuedAt();
  const expiresAt = signed.expiresAt === undefined ? "1h" : signed.expiresAt;
  const signer = expiresAt === null ? jwt : jwt.setExpirationTime(expiresAt);
  const critical = Object.fromEntries((signed.crit ?? []).map((name) => [name, true]));
  return signer.sign(signed.key ?? signingKey, { crit: critical });
}

function signRaw(payload: Uint8Array): Promise<string> {
  return new CompactSign(payload).setProtectedHeader({ alg: "ES256", kid: KID }).sign(signingKey);
}

function clockAt(start: number) {
  const at = { now: start };
  return { at, now: () => at.now };
}

describe("a Supabase JWT (eyJ…)", () => {
  test("verified against the JWKS, it resolves to its User, the Space they own and its aal", async () => {
    const { resolve } = createPrincipalResolver({ database, jwks });

    expect(await resolve(await signJwt())).toEqual({
      kind: "user",
      userId: OWNER_ID,
      spaceId: ownerSpace,
      aal: "aal1",
    });
    expect(await resolve(await signJwt({ sub: OTHER_ID, claims: { aal: "aal2" } }))).toEqual({
      kind: "user",
      userId: OTHER_ID,
      spaceId: otherSpace,
      aal: "aal2",
    });
  });

  test("the Space of a User is read once, then from the cache", async () => {
    const { resolve } = createPrincipalResolver({ database, jwks });
    const transactions = spyOn(database, "transaction");
    try {
      const first = await resolve(await signJwt());
      const second = await resolve(await signJwt({ claims: { aal: "aal2" } }));

      expect([first?.spaceId, second?.spaceId]).toEqual([ownerSpace, ownerSpace]);
      expect(transactions).toHaveBeenCalledTimes(1);
    } finally {
      transactions.mockRestore();
    }
  });

  test.each<[string, () => Promise<string>]>([
    ["signed by another key under the JWKS's kid", () => signJwt({ key: strangerKey })],
    [
      "under a kid the JWKS does not hold",
      () => signJwt({ key: strangerKey, kid: "rotated-away" }),
    ],
    ["with a critical header the API does not know", () => signJwt({ crit: ["x-unknown"] })],
    ["whose payload is not JSON", () => signRaw(new TextEncoder().encode("not json"))],
    ["that is not a JWS at all", async () => "eyJnot-a-jwt"],
    ["with two segments", async () => "eyJhbGciOiJFUzI1NiJ9.e30"],
    [
      "signed with HS256",
      () =>
        signJwt({ alg: "HS256", key: new TextEncoder().encode("a-shared-secret-32-bytes-long!!") }),
    ],
    ["expired", () => signJwt({ expiresAt: Math.floor(Date.now() / 1000) - 60 })],
    ["without exp", () => signJwt({ expiresAt: null })],
    ["for another audience", () => signJwt({ audience: "anon" })],
    ["without an aal claim", () => signJwt({ claims: { role: "authenticated" } })],
    ["for a User who owns no Space", () => signJwt({ sub: crypto.randomUUID() })],
    ["with a bad signature", async () => "eyJhbGciOiJFUzI1NiJ9.e30.not-a-signature"],
  ])("a JWT %s resolves to no principal", async (_case, token) => {
    const { resolve } = createPrincipalResolver({ database, jwks });

    expect(await resolve(await token())).toBeNull();
  });

  test("a JWKS that holds two keys under the token's kid resolves it to no principal", async () => {
    const twice = await exportJWK(
      (await generateKeyPair("ES256", { extractable: true })).publicKey,
    );
    const once = { ...twice, kid: KID, alg: "ES256" };
    const { resolve } = createPrincipalResolver({
      database,
      jwks: createLocalJWKSet({ keys: [once, { ...once }] }),
    });

    expect(await resolve(await signJwt())).toBeNull();
  });

  test("a JWT signed with RS256 by a key the JWKS holds resolves to no principal", async () => {
    const rsa = await generateKeyPair("RS256", { extractable: true });
    const rsaKid = "rsa-key";
    const { resolve } = createPrincipalResolver({
      database,
      jwks: createLocalJWKSet({
        keys: [{ ...(await exportJWK(rsa.publicKey)), kid: rsaKid, alg: "RS256" }],
      }),
    });

    expect(
      await resolve(await signJwt({ alg: "RS256", kid: rsaKid, key: rsa.privateKey })),
    ).toBeNull();
  });

  test("with no JWKS configured, a valid JWT resolves to no principal", async () => {
    const { resolve } = createPrincipalResolver({ database, jwks: null });

    expect(await resolve(await signJwt())).toBeNull();
  });

  test("a JWKS that answers 503 fails the call instead of refusing the token", async () => {
    const server = Bun.serve({ port: 0, fetch: () => new Response("down", { status: 503 }) });
    try {
      const unreachable = createRemoteJWKSet(new URL(`http://127.0.0.1:${server.port}/jwks.json`));
      const { resolve } = createPrincipalResolver({ database, jwks: unreachable });

      expect(
        await resolve(await signJwt()).then(String, (error: unknown) => `rejected: ${error}`),
      ).toBe("rejected: JOSEError: Expected 200 OK from the JSON Web Key Set HTTP response");
    } finally {
      await server.stop(true);
    }
  });
});

describe("an API key (sumdoor_pat_…)", () => {
  test("the seeded pat-read key resolves to its owner, Space and stored scopes", async () => {
    const { resolve } = createPrincipalResolver({ database, jwks: null });
    const row = await keyRow("pat-read");

    expect<unknown>(await resolve(SEED_PAT_READ)).toEqual({
      kind: "api_key",
      keyId: String(row?.id),
      userId: OWNER_ID,
      spaceId: ownerSpace,
      scopes: row?.scopes,
      disabledTools: [],
    });
  });

  test("a key carries the tools its row disables", async () => {
    const token = await mintKey("disabled", {});
    await asServiceRole(
      database,
      sql`update private.api_keys set disabled_tools = '{profile_update}' where name = 'resolve-disabled'`,
    );
    const { resolve } = createPrincipalResolver({ database, jwks: null });

    expect(await resolve(token)).toMatchObject({
      kind: "api_key",
      scopes: ["profile.read"],
      disabledTools: ["profile_update"],
    });
  });

  test("a cached key that is revoked stops answering once the TTL has passed", async () => {
    const token = await mintKey("cached", {});
    const { at, now } = clockAt(Date.now());
    const { resolve } = createPrincipalResolver({ database, jwks: null, now });
    expect((await resolve(token))?.kind).toBe("api_key");

    await asServiceRole(
      database,
      sql`update private.api_keys set revoked_at = now() where name = 'resolve-cached'`,
    );
    at.now += LOOKUP_TTL_MS - 1;
    expect((await resolve(token))?.kind).toBe("api_key");
    at.now += 1;
    expect(await resolve(token)).toBeNull();
  });

  test("a cached key that is revoked and evicted stops answering at once", async () => {
    const token = await mintKey("evicted", {});
    const { resolve, evict } = createPrincipalResolver({ database, jwks: null });
    expect((await resolve(token))?.kind).toBe("api_key");

    await revoke("resolve-evicted");
    evict(sha256Hex(token));
    expect(await resolve(token)).toBeNull();
  });

  test("a lookup in flight when its key is evicted is not cached", async () => {
    const token = await mintKey("in-flight", {});
    const { resolve, evict } = createPrincipalResolver({ database, jwks: null });

    const inFlight = resolve(token);
    evict(sha256Hex(token));
    expect((await inFlight)?.kind).toBe("api_key");

    await revoke("resolve-in-flight");
    expect(await resolve(token)).toBeNull();
  });

  test("a cached key stops answering at its own expiry, inside the TTL", async () => {
    const token = await mintKey("expiring", { expiresAt: sql`now() + interval '120 seconds'` });
    const { at, now } = clockAt(Date.now());
    const { resolve } = createPrincipalResolver({ database, jwks: null, now });
    expect((await resolve(token))?.kind).toBe("api_key");

    at.now += 30_000;
    expect((await resolve(token))?.kind).toBe("api_key");
    at.now += 150_000;
    expect(await resolve(token)).toBeNull();
  });

  test("last_used_at is written on first use, then at most once a minute", async () => {
    const token = await mintKey("stamped", {});
    const { at, now } = clockAt(Date.now());
    const { resolve } = createPrincipalResolver({ database, jwks: null, now });
    const plant = () =>
      asServiceRole(
        database,
        sql`update private.api_keys set last_used_at = ${STAMP_SENTINEL} where name = 'resolve-stamped'`,
      );

    await resolve(token);
    expect(await keyRow("resolve-stamped")).toMatchObject({ unset: false, sentinel: false });

    await plant();
    at.now += 59_999;
    await resolve(token);
    expect(await keyRow("resolve-stamped")).toMatchObject({ sentinel: true });

    at.now += 1;
    await resolve(token);
    expect(await keyRow("resolve-stamped")).toMatchObject({ unset: false, sentinel: false });
  });
});

describe("an OAuth token (sumdoor_at_…)", () => {
  test("an unrevoked, unexpired token resolves to its User, Space, client, scopes and resource", async () => {
    const { resolve } = createPrincipalResolver({ database, jwks: null });

    expect(await resolve(fixtures.token)).toEqual({
      kind: "oauth",
      userId: OWNER_ID,
      spaceId: ownerSpace,
      clientId: CLIENT_ID,
      scopes: ["profile.read"],
      resource: RESOURCE,
    });
  });

  test("a cached token stops answering at its own expiry, inside the TTL", async () => {
    const token = await mintToken("expiring", { expiresAt: sql`now() + interval '120 seconds'` });
    const { at, now } = clockAt(Date.now());
    const { resolve } = createPrincipalResolver({ database, jwks: null, now });
    expect((await resolve(token))?.kind).toBe("oauth");

    at.now += 30_000;
    expect((await resolve(token))?.kind).toBe("oauth");
    at.now += 150_000;
    expect(await resolve(token)).toBeNull();
  });
});

describe("an opaque bearer that does not resolve", () => {
  test.each<[string, () => string]>([
    ["an unknown API key", () => "sumdoor_pat_neverMintedAnywhere0000000000000000000000"],
    ["a revoked API key", () => fixtures.revokedKey],
    ["an expired API key", () => fixtures.expiredKey],
    ["an unknown OAuth token", () => "sumdoor_at_neverIssuedAnywhere00000000000000000000000"],
    ["an expired OAuth token", () => fixtures.expiredToken],
    ["a revoked OAuth token", () => fixtures.revokedToken],
    ["a bearer with no known prefix", () => SEED_PAT_READ.replace("sumdoor_pat_", "sumdoor_key_")],
  ])("%s resolves to no principal", async (_case, token) => {
    const { resolve } = createPrincipalResolver({ database, jwks: null });

    expect(await resolve(token())).toBeNull();
  });
});
