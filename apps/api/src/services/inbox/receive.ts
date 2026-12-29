import { Parser } from "htmlparser2";
import { z } from "zod";

// Source: DS-371. Bound the entire receive operation, including redirects and URL refresh.
const EMAIL_IMAGE_BYTES = 100_000;
const RECEIVE_MS = 60_000;
const REDIRECTS = 3;
const CDN = "https://cdn.resend.app";
const types = new Set(["application/pdf", "image/jpeg", "image/png", "image/webp"]);

export type RequestFile = (url: string, init: RequestInit) => Promise<Response>;

function mediaTypeOf(value: string) {
  return value.split(";")[0]?.trim().toLowerCase() ?? "";
}

const mail = z.object({
  id: z.uuid(),
  text: z.string().nullish(),
  html: z.string().nullish(),
  headers: z.record(z.string(), z.string()).nullish(),
  authentication: z.object({ spf: z.string().nullish(), dkim: z.string().nullish() }).nullish(),
});
const page = z.object({
  has_more: z.boolean().optional(),
  data: z.array(
    z.object({
      id: z.string().min(1),
      size: z.int().nonnegative(),
      content_type: z.string().transform(mediaTypeOf),
      download_url: z.string(),
    }),
  ),
});
type Attachment = z.infer<typeof page>["data"][number];

function verdictOf(message: z.infer<typeof mail>) {
  const results = Object.entries(message.headers ?? {}).filter(
    ([name]) => name.toLowerCase() === "authentication-results",
  );
  const [host, ...checks] =
    results.length === 1 ? (results[0]?.[1].toLowerCase().split(";") ?? []) : [];
  function headerResult(key: "spf" | "dkim") {
    if (host?.trim() !== "mx.resend.com" && host?.trim() !== "resend.com") return undefined;
    const values = checks
      .map((part) => part.trim())
      .filter((part) => part.startsWith(key + "="))
      .map((part) => part.slice(key.length + 1).split(/\s/)[0]);
    if (key === "spf" && values.length !== 1) return undefined;
    const [first] = values;
    return values.every((value) => value === first) ? first : undefined;
  }
  function result(key: "spf" | "dkim") {
    const value = message.authentication?.[key]?.trim().toLowerCase() ?? headerResult(key);
    return value && /^(pass|fail|softfail|neutral|none|temperror|permerror)$/.test(value)
      ? value
      : "unknown";
  }
  return { spf: result("spf"), dkim: result("dkim") };
}

function preview(body: z.infer<typeof mail>) {
  if (body.text?.trim()) return body.text.trim();
  const hidden = new Set([
    "head",
    "script",
    "style",
    "iframe",
    "template",
    "object",
    "svg",
    "noscript",
  ]);
  const parts: string[] = [];
  let skip = 0;
  new Parser({
    onopentag(name) {
      if (hidden.has(name)) skip++;
      else if (name === "br") parts.push(" ");
    },
    onclosetag(name) {
      if (hidden.has(name)) skip--;
      else if (!skip) parts.push(" ");
    },
    ontext(text) {
      if (!skip) parts.push(text);
    },
  }).end(body.html ?? "");
  return parts.join("").replace(/\s+/g, " ").trim();
}

async function readBody(response: Response, type: string, bound: number) {
  const mime = mediaTypeOf(response.headers.get("content-type") ?? "");
  if (
    response.status !== 200 ||
    !response.body ||
    mime !== type ||
    Number(response.headers.get("content-length")) > bound
  ) {
    await response.body?.cancel();
    throw new Error("Invalid receive response");
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = response.body.getReader();
  for (;;) {
    const part = await reader.read();
    if (part.done) return Buffer.concat(chunks, size);
    size += part.value.length;
    if (size > bound) {
      await reader.cancel();
      throw new Error("Receive bound exceeded");
    }
    chunks.push(part.value);
  }
}

export async function receiveEmail(
  emailId: string,
  {
    key,
    maxBytes,
    request = fetch,
    onAttachmentFailure,
  }: {
    key: string;
    maxBytes: number;
    request?: RequestFile;
    onAttachmentFailure?: (error: unknown) => void;
  },
) {
  const root = "https://api.resend.com/emails/receiving/" + z.uuid().parse(emailId);
  const signal = AbortSignal.timeout(RECEIVE_MS);
  async function get(path: string): Promise<unknown> {
    const response = await request(root + path, {
      signal,
      redirect: "manual",
      headers: { authorization: "Bearer " + key },
    });
    const data = await readBody(response, "application/json", maxBytes);
    return JSON.parse(data.toString("utf8"));
  }
  async function list() {
    const result: Attachment[] = [];
    const seen = new Set<string>();
    let path = "/attachments";
    for (;;) {
      const { data, has_more } = page.parse(await get(path));
      for (const item of data) {
        if (seen.has(item.id)) throw new Error("Duplicate attachment");
        seen.add(item.id);
        result.push(item);
      }
      if (!has_more) return result;
      const last = data.at(-1);
      if (!last) throw new Error("Incomplete attachment page");
      path = "/attachments?after=" + encodeURIComponent(last.id);
    }
  }
  async function download(file: Attachment) {
    let url = new URL(file.download_url);
    for (let hop = 0; hop <= REDIRECTS; hop++) {
      if (url.protocol !== "https:" || url.origin !== CDN || url.username || url.password)
        throw new Error("Untrusted attachment location");
      const response = await request(url.href, { signal, redirect: "manual", credentials: "omit" });
      if (response.status === 403) {
        await response.body?.cancel();
        return null;
      }
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        await response.body?.cancel();
        const next = response.headers.get("location");
        if (!next) throw new Error("Missing attachment location");
        url = new URL(next, url);
        continue;
      }
      const bytes = await readBody(response, file.content_type, file.size);
      if (bytes.length !== file.size) throw new Error("Incomplete attachment");
      return bytes;
    }
    throw new Error("Too many redirects");
  }
  async function attachment(file: Attachment) {
    if (!types.has(file.content_type) || file.size > maxBytes)
      throw new Error("Invalid attachment");
    let bytes = await download(file);
    if (!bytes) {
      const refreshed = (await list()).find((entry) => entry.id === file.id);
      if (
        !refreshed ||
        refreshed.content_type !== file.content_type ||
        refreshed.size !== file.size
      )
        throw new Error("Attachment changed");
      bytes = await download(refreshed);
    }
    if (!bytes) throw new Error("Attachment unavailable");
    return { bytes, mediaType: file.content_type };
  }
  const message = mail.parse(await get(""));
  if (message.id !== emailId) throw new Error("Mismatched email");
  async function* documents() {
    let found = false;
    for (const file of await list()) {
      if (file.content_type !== "application/pdf" && file.size < EMAIL_IMAGE_BYTES) continue;
      found = true;
      try {
        yield await attachment(file);
      } catch (error) {
        if (!onAttachmentFailure) throw error;
        onAttachmentFailure(error);
      }
    }
    if (!found) {
      const text = preview(message);
      if (text) {
        const bytes = Buffer.from(text);
        if (bytes.length > maxBytes) throw new Error("Receive bound exceeded");
        yield { bytes, mediaType: "text/plain" };
      }
    }
  }
  return { verdict: verdictOf(message), files: documents() };
}
