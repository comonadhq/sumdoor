import { afterAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  type Fetcher,
  fetchManifest,
  installAllPlatforms,
  type LockEntry,
  redactUrls,
  REPO_ROOT,
  tarballCacheDir,
  tarballManifest,
  tarballUrl,
  tarManifest,
} from "./licenses";

const trees: string[] = [];
afterAll(() => {
  for (const root of trees) rmSync(root, { recursive: true, force: true });
});

const tempDir = (prefix: string) => {
  const root = mkdtempSync(join(tmpdir(), prefix));
  trees.push(root);
  return root;
};

describe("licenses tarball cache on the real tree", () => {
  test("a second all-platform install, its tarball cache warm, makes no request", async () => {
    let requests = 0;
    const fetcher: Fetcher = (url, init) => {
      requests++;
      return fetch(url, init);
    };
    const first = await installAllPlatforms(REPO_ROOT, { fetcher });
    first.dispose();
    expect(first.unfetched).toEqual(new Map());
    expect(first.fetched.size).toBeGreaterThan(0);
    requests = 0;
    const second = await installAllPlatforms(REPO_ROOT, { fetcher });
    second.dispose();
    expect(requests).toBe(0);
    expect(second.fetched).toEqual(first.fetched);
    const cacheDir = tarballCacheDir(REPO_ROOT);
    for (const file of readdirSync(cacheDir)) {
      const cached = JSON.parse(readFileSync(join(cacheDir, file), "utf8"));
      for (const key of Object.keys(cached)) {
        expect(["integrity", "name", "version", "license", "licenses"]).toContain(key);
      }
    }
  }, 300_000);
});

describe("lock-pinned tarballs", () => {
  function tar(files: Record<string, string>): Uint8Array<ArrayBuffer> {
    const encoder = new TextEncoder();
    const blocks: Uint8Array[] = [];
    for (const [path, text] of Object.entries(files)) {
      const body = encoder.encode(text);
      const header = new Uint8Array(512);
      const field = (at: number, value: string) => header.set(encoder.encode(value), at);
      field(0, path);
      field(100, "0000644\0");
      field(124, `${body.length.toString(8).padStart(11, "0")}\0`);
      field(136, "00000000000\0");
      field(156, "0");
      field(257, "ustar\0");
      field(263, "00");
      header.fill(0x20, 148, 156);
      const sum = header.reduce((total, byte) => total + byte, 0);
      field(148, `${sum.toString(8).padStart(6, "0")}\0 `);
      blocks.push(header, body, new Uint8Array((512 - (body.length % 512)) % 512));
    }
    blocks.push(new Uint8Array(1024));
    return Uint8Array.from(Buffer.concat(blocks));
  }
  const pkg = (name: string, version: string) =>
    JSON.stringify({ name, version, license: "Apache-2.0" });

  test("the top-level package.json is read; a nested one is not", () => {
    const archive = tar({
      "package/LICENSE": "x".repeat(700),
      "package/lib/package.json": pkg("fixture-nested", "9.9.9"),
      "package/package.json": pkg("fixture-bin", "1.0.0"),
    });
    expect(tarManifest(archive)).toMatchObject({ name: "fixture-bin", license: "Apache-2.0" });
    expect(tarManifest(tar({ "package/README.md": "no manifest" }))).toBeNull();
  });

  test("the tarball URL: the lock's own URL, else the registry's npm layout", () => {
    const entry = (name: string, version: string, registry = ""): LockEntry => ({
      key: name,
      name,
      version,
      meta: {},
      registry,
      integrity: "sha512-x",
      resolution: null,
    });
    expect(tarballUrl(entry("@scope/bin-netbsd-x64", "7.0.2"))).toBe(
      "https://registry.npmjs.org/@scope/bin-netbsd-x64/-/bin-netbsd-x64-7.0.2.tgz",
    );
    expect(
      tarballUrl(entry("bin", "1.0.0"), { NPM_CONFIG_REGISTRY: "http://mirror.invalid/npm" }),
    ).toBe("http://mirror.invalid/npm/bin/-/bin-1.0.0.tgz");
    expect(tarballUrl(entry("bin", "1.0.0", "https://r.invalid/bin/-/bin-1.0.0.tgz"))).toBe(
      "https://r.invalid/bin/-/bin-1.0.0.tgz",
    );
    expect(tarballUrl(entry("bin", "file:./x"))).toBeNull();
  });

  test("a tarball is read only when it matches the integrity bun.lock pins", async () => {
    const gz = Bun.gzipSync(tar({ "package/package.json": pkg("fixture-bin", "1.0.0") }));
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: (request) =>
        new URL(request.url).pathname === "/fixture-bin/-/fixture-bin-1.0.0.tgz"
          ? new Response(gz)
          : new Response("not found", { status: 404 }),
    });
    try {
      const env = { NPM_CONFIG_REGISTRY: server.url.href };
      const pinned = `sha512-${createHash("sha512").update(gz).digest("base64")}`;
      const entry = (version: string, integrity: string): LockEntry => ({
        key: "fixture-bin",
        name: "fixture-bin",
        version,
        meta: { os: "none" },
        registry: "",
        integrity,
        resolution: null,
      });
      expect(await fetchManifest(entry("1.0.0", pinned), env)).toMatchObject({
        name: "fixture-bin",
        license: "Apache-2.0",
      });
      const tampered = `sha512-${createHash("sha512").update("other").digest("base64")}`;
      await expect(fetchManifest(entry("1.0.0", tampered), env)).rejects.toThrow(
        "does not match the integrity bun.lock pins",
      );
      await expect(fetchManifest(entry("2.0.0", pinned), env)).rejects.toThrow("HTTP 404");
    } finally {
      server.stop(true);
    }
  });

  test("a warm cache answers with no request, and only for the integrity it was written under", async () => {
    const gz = Bun.gzipSync(
      tar({
        "package/package.json": JSON.stringify({
          name: "fixture-bin",
          version: "1.0.0",
          license: "Apache-2.0",
          scripts: { postinstall: "node install.js" },
        }),
      }),
    );
    let requests = 0;
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () => {
        requests++;
        return new Response(gz);
      },
    });
    try {
      const cacheDir = tarballCacheDir(tempDir("sumdoor-licences-cache-"));
      const integrity = `sha512-${createHash("sha512").update(gz).digest("base64")}`;
      const cacheFile = `${createHash("sha512").update(gz).digest("hex")}.json`;
      const entry: LockEntry = {
        key: "fixture-bin",
        name: "fixture-bin",
        version: "1.0.0",
        meta: { os: "none" },
        registry: "",
        integrity,
        resolution: null,
      };
      const options = { cacheDir, env: { NPM_CONFIG_REGISTRY: server.url.href } };
      const judged = { name: "fixture-bin", version: "1.0.0", license: "Apache-2.0" };
      expect(await tarballManifest(entry, options)).toEqual(judged);
      expect(requests).toBe(1);
      const written = JSON.parse(readFileSync(join(cacheDir, cacheFile), "utf8"));
      expect(written).toEqual({ integrity, ...judged });
      expect(await tarballManifest(entry, options)).toEqual(judged);
      expect(requests).toBe(1);
      const forged = { integrity: `${integrity}x`, name: "fixture-bin", version: "1.0.0" };
      writeFileSync(join(cacheDir, cacheFile), JSON.stringify({ ...forged, license: "MIT" }));
      expect(await tarballManifest(entry, options)).toEqual(judged);
      expect(requests).toBe(2);
      const tampered = `sha512-${createHash("sha512").update("other").digest("base64")}`;
      await expect(tarballManifest({ ...entry, integrity: tampered }, options)).rejects.toThrow(
        "does not match the integrity bun.lock pins",
      );
      expect(readdirSync(cacheDir)).toEqual([cacheFile]);
    } finally {
      server.stop(true);
    }
  });

  test("no failure names a registry URL's credentials", async () => {
    const gz = Bun.gzipSync(tar({ "package/package.json": pkg("fixture-other", "1.0.0") }));
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: (request) =>
        new URL(request.url).pathname === "/fixture-bin/-/fixture-bin-1.0.0.tgz"
          ? new Response(gz)
          : new Response("unauthorised", { status: 401 }),
    });
    const gone = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
    gone.stop(true);
    const withSecret = (url: URL) => url.href.replace("://", "://sumdoor-user:s3cret-token@");
    try {
      const env = { NPM_CONFIG_REGISTRY: withSecret(server.url) };
      const refused = { NPM_CONFIG_REGISTRY: withSecret(gone.url) };
      const pinned = `sha512-${createHash("sha512").update(gz).digest("base64")}`;
      const entry = (version: string, integrity = pinned): LockEntry => ({
        key: "fixture-bin",
        name: "fixture-bin",
        version,
        meta: { os: "none" },
        registry: "",
        integrity,
        resolution: null,
      });
      const failures: Array<[() => Promise<unknown>, string]> = [
        [() => fetchManifest(entry("2.0.0"), env), "HTTP 401"],
        [() => fetchManifest(entry("1.0.0", `sha512-${"A".repeat(86)}==`), env), "integrity"],
        [() => fetchManifest(entry("1.0.0"), env), "holds no package.json for fixture-bin@1.0.0"],
        [() => fetchManifest(entry("1.0.0"), refused), `GET http://***@127.0.0.1:${gone.port}/`],
      ];
      for (const [attempt, reason] of failures) {
        const failure = await attempt().then(
          () => "resolved",
          (error: unknown) => String(error),
        );
        expect(failure).toContain(reason);
        expect(failure).toContain("://***@127.0.0.1:");
        expect(failure).not.toContain("s3cret");
        expect(failure).not.toContain("sumdoor-user");
      }
    } finally {
      server.stop(true);
    }
  });

  test("credentials are redacted from every URL form a message can carry; nothing else changes", () => {
    expect(redactUrls("GET https://sumdoor-user:s3cret@r.invalid/x/-/x-1.0.0.tgz: HTTP 401")).toBe(
      "GET https://***@r.invalid/x/-/x-1.0.0.tgz: HTTP 401",
    );
    expect(redactUrls("x@git+https://s3cret@github.com/o/r.git#0123")).toBe(
      "x@git+https://***@github.com/o/r.git#0123",
    );
    expect(redactUrls("https://r.invalid/x.tgz?_authToken=s3cret&v=1&sig=s3cret")).toBe(
      "https://r.invalid/x.tgz?_authToken=***&v=1&sig=***",
    );
    expect(redactUrls("//r.invalid/:_authToken=s3cret and _password=s3cret")).toBe(
      "//r.invalid/:_authToken=*** and _password=***",
    );
    const plain = "x@git+file:///tmp/x#0123 from https://registry.npmjs.org/x/-/x-1.0.0.tgz";
    expect(redactUrls(plain)).toBe(plain);
    expect(redactUrls(redactUrls("https://u:p@r.invalid/?token=t"))).toBe(
      "https://***@r.invalid/?token=***",
    );
    expect(redactUrls("(GET https://u:p@r.invalid/x.tgz?token=t: HTTP 401).")).toBe(
      "(GET https://***@r.invalid/x.tgz?token=***: HTTP 401).",
    );
  });
});
