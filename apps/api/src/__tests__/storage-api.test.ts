import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";

import { z } from "zod";

// Source: docs/DEPLOYMENT.md §5.4 and §5.5.
const stack = z
  .object({
    SUPABASE_URL: z.url({ protocol: /^http$/, hostname: /^(?:127\.0\.0\.1|localhost)$/ }),
    SUPABASE_SECRET_KEY: z.string().min(1),
  })
  .parse(process.env);

const refusal = z.object({ code: z.string() });

function storage(path: string, init: RequestInit = {}, token = stack.SUPABASE_SECRET_KEY) {
  return fetch(new URL(`/storage/v1${path}`, stack.SUPABASE_URL), {
    ...init,
    headers: { ...init.headers, apikey: token },
  });
}

async function codeOf(response: Response): Promise<string> {
  return refusal.parse(await response.json()).code;
}

describe("the Storage API of the local stack", () => {
  test("[control:T39-STORAGE-SERVES] vault takes an object, serves its bytes by key and by signed URL, and removes it", async () => {
    const object = `vault/${randomUUID()}/uploads/${randomUUID()}`;
    const bytes = new TextEncoder().encode("date,amount\n2026-10-31,-12.50\n");
    try {
      const uploaded = await storage(`/object/${object}`, {
        method: "POST",
        headers: { "content-type": "text/csv" },
        body: bytes,
      });
      expect(uploaded.status).toBe(200);

      const read = await storage(`/object/${object}`);
      expect(read.status).toBe(200);
      expect(await read.bytes()).toEqual(bytes);

      const refused = await storage(`/object/${object}`, {}, "not-a-key");
      expect(await codeOf(refused)).toBe("AccessDenied");

      const signed = await storage(`/object/sign/${object}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ expiresIn: 60 }),
      });
      const { signedURL } = z.object({ signedURL: z.string() }).parse(await signed.json());
      const served = await fetch(new URL(`/storage/v1${signedURL}`, stack.SUPABASE_URL));
      expect(served.status).toBe(200);
      expect(await served.bytes()).toEqual(bytes);
    } finally {
      await storage(`/object/${object}`, { method: "DELETE" });
    }
    expect(await codeOf(await storage(`/object/${object}`))).toBe("NoSuchKey");
  });
});
