import { z } from "zod";

const STORAGE = z.object({ SUPABASE_URL: z.url(), SUPABASE_SECRET_KEY: z.string().trim().min(1) });

const STORAGE_TIMEOUT_MS = 60_000;

export function vault(signal?: AbortSignal) {
  const env = STORAGE.safeParse(process.env);
  if (!env.success) return null;
  const { SUPABASE_SECRET_KEY: apikey, SUPABASE_URL: origin } = env.data;
  const url = (path: string) => new URL(`/storage/v1${path}`, origin);
  function requestSignal() {
    const timeout = AbortSignal.timeout(STORAGE_TIMEOUT_MS);
    return signal ? AbortSignal.any([signal, timeout]) : timeout;
  }
  return {
    async attachment(path: string) {
      const request = requestSignal();
      try {
        const response = await fetch(url(`/object/vault/${path}`), {
          headers: { apikey },
          signal: request,
        });
        if (response.ok) return await response.bytes();
        await response.body?.cancel();
      } catch {
        request.throwIfAborted();
        // B09/S7 retains the Attachment kind with a null path when Storage cannot read it.
      }
      return null;
    },
    async upload(path: string, zip: Blob) {
      const response = await fetch(url(`/object/vault/${path}`), {
        method: "POST",
        headers: { apikey, "content-type": "application/zip", "x-upsert": "true" },
        body: zip,
        signal: requestSignal(),
      });
      await response.body?.cancel();
      if (!response.ok) throw new Error("Export upload failed");
    },
    async sign(path: string, expiresIn: number) {
      const target = `/object/sign/vault/${path}`;
      const response = await fetch(url(target), {
        method: "POST",
        headers: { apikey, "content-type": "application/json" },
        body: JSON.stringify({ expiresIn }),
        signal: requestSignal(),
      });
      if (!response.ok) {
        await response.body?.cancel();
        throw new Error("Export signing failed");
      }
      const { signedURL } = z
        .object({ signedURL: z.string().startsWith(`${target}?`) })
        .parse(await response.json());
      return url(signedURL).href;
    },
  };
}
