import { expect, test } from "bun:test";

import { receiveEmail, type RequestFile } from "../receive";

const emailId = crypto.randomUUID();
const url = "https://cdn.resend.app/receipt";
const pdf = {
  id: crypto.randomUUID(),
  content_type: "application/pdf",
  size: 3,
  download_url: url,
};
const message = {
  id: emailId,
  headers: { "Authentication-Results": "mx.resend.com; spf=pass; dkim=fail" },
};
const options = { key: "synthetic", maxBytes: 10 * 1024 * 1024 };
const json = (data: unknown) => Response.json(data);
async function read(request: RequestFile) {
  const result = await receiveEmail(emailId, { ...options, request });
  const files = [];
  for await (const file of result.files) files.push(file);
  return { files, verdict: result.verdict };
}

test("[control:INGEST-REFRESH] refresh a 403 once and send the key only to the receiving API", async () => {
  const calls: string[] = [];
  const received = await read(async (address, init) => {
    const target = new URL(address);
    calls.push(target.pathname);
    expect(init.redirect).toBe("manual");
    expect(init.signal).toBeDefined();
    if (target.hostname === "api.resend.com") {
      expect(new Headers(init.headers).get("authorization")).toBe("Bearer synthetic");
      if (!target.pathname.endsWith("/attachments")) return json(message);
      return json({ data: [{ ...pdf, download_url: calls.length === 2 ? url : url + "2" }] });
    }
    expect(new Headers(init.headers).has("authorization")).toBe(false);
    return address === url
      ? new Response(null, { status: 403 })
      : new Response("pdf", { headers: { "content-type": "application/pdf" } });
  });
  expect(received.verdict).toEqual({ spf: "pass", dkim: "fail" });
  expect(received.files[0]?.bytes.toString()).toBe("pdf");
  expect(calls).toEqual([
    "/emails/receiving/" + emailId,
    "/emails/receiving/" + emailId + "/attachments",
    "/receipt",
    "/emails/receiving/" + emailId + "/attachments",
    "/receipt2",
  ]);
});
test.each([
  "http://cdn.resend.app/a",
  "https://localhost/a",
  "https://127.0.0.1/",
  "https://169.254.169.254/",
  "https://[::1]/",
  "https://10.0.0.1/",
  "https://cdn.resend.app.example.test/",
  "https://cdn.resend.app@evil.test/",
  "https://cdn.resend.app:444/x",
])("[control:INGEST-URL] refuse %s before the first request and on redirect", async (bad) => {
  for (const redirect of [true, false]) {
    const downloads: string[] = [];
    await expect(
      read(async (address) => {
        if (address.endsWith(emailId)) return json(message);
        if (address.includes("/attachments"))
          return json({ data: [{ ...pdf, download_url: redirect ? url : bad }] });
        downloads.push(address);
        return Response.redirect(bad);
      }),
    ).rejects.toThrow();
    expect(downloads).toEqual(redirect ? [url] : []);
  }
});
test("bound bytes, reject a different type and stop on the second 403", async () => {
  for (const status of [200, 403, 301, 413]) {
    let requests = 0;
    await expect(
      read(async (address) => {
        if (address.endsWith(emailId)) return json(message);
        if (address.includes("/attachments")) return json({ data: [pdf] });
        requests++;
        if (status === 200)
          return new Response("abc", { headers: { "content-type": "text/html" } });
        if (status === 413)
          return new Response("abcd", { headers: { "content-type": "application/pdf" } });
        if (status === 301) return Response.redirect(url);
        return new Response(null, { status });
      }),
    ).rejects.toThrow();
    expect(requests).toBe(status === 403 ? 2 : status === 301 ? 4 : 1);
  }
});
test.each([99_999, 100_000, 100_001])(
  "[control:INGEST-SIZE] email image with %i bytes and a small PDF",
  async (size) => {
    const { files } = await read(async (address) => {
      if (address.endsWith(emailId)) return json(message);
      if (address.includes("/attachments"))
        return json({
          data: [
            pdf,
            {
              ...pdf,
              id: crypto.randomUUID(),
              content_type: "image/png",
              size,
              download_url: url + "2",
            },
          ],
        });
      const image = address.endsWith("2");
      return new Response(Buffer.alloc(image ? size : 3), {
        headers: { "content-type": image ? "image/png" : "application/pdf" },
      });
    });
    expect(files.map((file) => file.bytes.length)).toEqual(size < 100_000 ? [3] : [3, size]);
  },
);
test.each([
  ["Application/PDF", "application/pdf", 3],
  ["application/pdf; name=receipt.pdf", "application/pdf", 3],
  ["IMAGE/JPEG; charset=binary", "image/jpeg", 100_000],
] as const)(
  "normalise %s before the size check and download",
  async (content_type, mediaType, size) => {
    const { files } = await read(async (address) => {
      if (address.endsWith(emailId)) return json(message);
      if (address.includes("/attachments")) return json({ data: [{ ...pdf, content_type, size }] });
      return new Response(Buffer.alloc(size), { headers: { "content-type": mediaType } });
    });
    expect(files.map((file) => file.mediaType)).toEqual([mediaType]);
  },
);

test.each([
  [
    { spf: " PASS ", dkim: "FAIL" },
    { spf: "pass", dkim: "fail" },
  ],
  [{}, { spf: "pass", dkim: "fail" }],
  [{ spf: "fail" }, { spf: "fail", dkim: "fail" }],
  [{ dkim: " Pass " }, { spf: "pass", dkim: "pass" }],
] as const)(
  "use trusted headers for each missing verdict in %j",
  async (authentication, expected) => {
    const { verdict } = await receiveEmail(emailId, {
      ...options,
      request: async () => json({ ...message, authentication }),
    });
    expect(verdict).toEqual(expected);
  },
);

test.each([
  ["dkim=pass header.d=amazon.co.uk; dkim=pass header.d=amazonses.com", "pass"],
  ["dkim=fail; dkim=fail", "fail"],
  ["dkim=pass; dkim=fail", "unknown"],
] as const)("require agreement across trusted DKIM results for %s", async (checks, dkim) => {
  const { verdict } = await receiveEmail(emailId, {
    ...options,
    request: async () =>
      json({
        id: emailId,
        headers: { "Authentication-Results": "mx.resend.com; spf=pass; " + checks },
      }),
  });
  expect(verdict).toEqual({ spf: "pass", dkim });
});

test("bound the UTF-8 preview after HTML entities expand", async () => {
  const maxBytes = 1000;
  const body = { id: emailId, html: "&nGt;".repeat(180) };
  expect(Buffer.byteLength(JSON.stringify(body))).toBeLessThan(maxBytes);
  const mail = await receiveEmail(emailId, {
    ...options,
    maxBytes,
    request: async (address) => json(address.endsWith(emailId) ? body : { data: [] }),
  });
  await expect(mail.files.next()).rejects.toThrow("Receive bound exceeded");
});

test("keep plain preview text without remote resources, scripts, raw mail or untrusted results", async () => {
  const { files, verdict } = await read(async (address) => {
    if (address.endsWith(emailId))
      return json({
        id: emailId,
        headers: { "authentication-results": "sender.test; spf=pass; dkim=pass" },
        raw: { download_url: url },
        html: '<style>hidden</style><script>bad()</script><p>Tea &amp; cake</p><img src="https://example.test/img">',
      });
    if (address.includes("/attachments")) return json({ data: [] });
    throw new Error("unexpected request");
  });
  expect(files.map((file) => file.bytes.toString())).toEqual(["Tea & cake"]);
  expect(verdict).toEqual({ spf: "unknown", dkim: "unknown" });
});
