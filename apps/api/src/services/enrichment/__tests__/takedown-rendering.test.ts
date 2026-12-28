import { afterEach, expect, spyOn, test } from "bun:test";

import { createClient } from "@supabase/supabase-js";
import { z } from "zod";

import { brandfetchClientId } from "../env";
import { type LogoRow, privateLogoPath, publicLogoPath, resolveLogos } from "../logos";

const originalId = process.env.BRANDFETCH_CLIENT_ID;
afterEach(() => {
  if (originalId === undefined) delete process.env.BRANDFETCH_CLIENT_ID;
  else process.env.BRANDFETCH_CLIENT_ID = originalId;
});

const owner = crypto.randomUUID();
const other = crypto.randomUUID();
const id = crypto.randomUUID();
const name = "Orchard Market";
const domain = "orchard.invalid";
const providerLogoUrl = "https://provider.invalid/logo";
const merchant = {
  id,
  domain,
  takedown: false,
  logoSource: "admin",
  logoPath: publicLogoPath(id),
  logoEtag: "v/1",
} as const;
const plain = { ...merchant, logoSource: null, logoPath: null, logoEtag: null };
const override = { spaceId: owner, merchantId: id, logoPath: privateLogoPath(owner, id) };
const row = { name, merchant, override, provider: "plaid", providerLogoUrl } satisfies LogoRow;
const base = "https://storage.invalid";
const admin = `${base}/storage/v1/object/public/media/merchant-logos/${id}.webp?v=v%2F1`;

test("[control:B18-ORDER] takedown precedes signing, then admin, Plaid, browser and initials without server requests", async () => {
  const network = spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(
      () => {
        throw new Error("unexpected network call");
      },
      { preconnect: () => {} },
    ),
  );
  try {
    const { storage } = createClient(base, "fixture");
    process.env.BRANDFETCH_CLIENT_ID = "  demo  ";
    const browser = { name, domain, brandfetchClientId: "demo" };
    expect(
      await resolveLogos(storage, owner, [
        { ...row, merchant: { ...merchant, takedown: true } },
        { ...row, override: null },
        { ...row, merchant: plain, override: null },
        { ...row, merchant: plain, override: null, provider: "csv" },
        { name, merchant: { ...plain, domain: null } },
        { name, merchant: null },
      ]),
    ).toEqual([
      { kind: "monogram", name, takenDown: true },
      { ...browser, kind: "admin", src: admin },
      { ...browser, kind: "provider", src: providerLogoUrl },
      { ...browser, kind: "brandfetch" },
      { kind: "monogram", name, takenDown: false },
      { kind: "monogram", name, takenDown: false },
    ]);
    for (const missing of [undefined, "", "   "]) {
      if (missing === undefined) delete process.env.BRANDFETCH_CLIENT_ID;
      else process.env.BRANDFETCH_CLIENT_ID = missing;
      expect(brandfetchClientId()).toBeUndefined();
      expect(await resolveLogos(storage, owner, [{ name, merchant: plain }])).toEqual([
        { kind: "monogram", name, takenDown: false },
      ]);
    }
    expect(network).not.toHaveBeenCalled();
  } finally {
    network.mockRestore();
  }
});

test("[control:B18-SIGN] one batch signs distinct owner paths for one hour and handles missing objects by path", async () => {
  delete process.env.BRANDFETCH_CLIENT_ID;
  const second = crypto.randomUUID();
  const missing = privateLogoPath(owner, second);
  const calls: unknown[] = [];
  const { storage } = createClient(base, "fixture", {
    global: {
      fetch: Object.assign(
        async (url: unknown, init?: RequestInit) => {
          calls.push([String(url), JSON.parse(String(init?.body))]);
          return Response.json([
            { path: missing, error: "not found", signedURL: null },
            {
              path: override.logoPath,
              error: null,
              signedURL: "/object/sign/vault/logo?token=fixture",
            },
          ]);
        },
        { preconnect: () => {} },
      ),
    },
  });
  const result = await resolveLogos(storage, owner, [
    row,
    row,
    {
      name,
      merchant: { ...plain, id: second },
      override: { spaceId: owner, merchantId: second, logoPath: missing },
    },
    { ...row, override: { ...override, logoPath: privateLogoPath(other, id) } },
    { ...row, override: { ...override, merchantId: second } },
  ]);
  const signed = {
    name,
    kind: "private",
    src: base + "/storage/v1/object/sign/vault/logo?token=fixture",
  } as const;
  const published = { name, kind: "admin", src: admin } as const;
  expect(result).toEqual([
    signed,
    signed,
    { name, kind: "monogram", takenDown: false },
    published,
    published,
  ]);
  expect(await resolveLogos(storage, other, [row])).toEqual([published]);
  expect(calls).toEqual([
    [
      `${base}/storage/v1/object/sign/vault`,
      { paths: [override.logoPath, missing], expiresIn: 3600 },
    ],
  ]);
});

test("[control:B18-VAULT] only the owner gets a working signed URL from local Storage", async () => {
  delete process.env.BRANDFETCH_CLIENT_ID;
  const env = z
    .object({
      SUPABASE_URL: z.url({ protocol: /^http$/, hostname: /^(?:127\.0\.0\.1|localhost)$/ }),
      SUPABASE_SECRET_KEY: z.string().min(1),
    })
    .parse(process.env);
  const { storage } = createClient(env.SUPABASE_URL, env.SUPABASE_SECRET_KEY);
  const vault = storage.from("vault");
  const bytes = Buffer.from("UklGRh4AAABXRUJQVlA4TBEAAAAvAYAAAAfQy9YXqP+BiOh/AAA=", "base64");
  const { error } = await vault.upload(override.logoPath, bytes, { contentType: "image/webp" });
  expect(error).toBeNull();
  try {
    const [logo] = await resolveLogos(storage, owner, [row]);
    if (logo?.kind !== "private") throw new Error("missing private logo");
    const response = await fetch(logo.src);
    expect(response.ok).toBe(true);
    expect(Buffer.from(await response.arrayBuffer())).toEqual(bytes);
    expect(await resolveLogos(storage, other, [{ name, merchant: plain, override }])).toEqual([
      { name, kind: "monogram", takenDown: false },
    ]);
  } finally {
    expect((await vault.remove([override.logoPath])).error).toBeNull();
  }
});
