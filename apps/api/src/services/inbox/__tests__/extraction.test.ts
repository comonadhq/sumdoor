import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";

import { PDFDocument } from "@cantoo/pdf-lib";
import { createOrReuseInboxItem, getInboxItem } from "@sumdoor/db/queries/inbox";
import { classificationSchema, classifyRequest, extractRequest } from "@sumdoor/documents";
import {
  type ExtractionPart,
  type ExtractionProvider,
  type ExtractionRefusal,
  fakeProvider,
  goldenSchema,
} from "@sumdoor/llm";
import { getResolvedPDFJS } from "unpdf";
import { z } from "zod";

import {
  ADMIN_ID,
  loginAs,
  type MintedUser,
  mintUser,
  openDatabase,
  OTHER_ID,
  spaceIdOf,
} from "../../../__tests__/harness";
import { asService } from "../../../api/roles";
import type { WithServiceTransaction } from "../../../trpc/init";
import { jpeg, lossless, png } from "../../ledger/__tests__/attachment-fixtures";
import { attachmentStorage } from "../../ledger/transaction-attachments";
import { inboxProvider } from "../env";
import { extractInboxDocument } from "../extraction";
import { receiveEmail } from "../receive";
import { originalPath } from "../upload";

const db = openDatabase();
const jobs = openDatabase(loginAs("sumdoor_jobs", "sumdoor_jobs"));
const transact: WithServiceTransaction = (work) => asService(db, "read write", work);
const job: WithServiceTransaction = (run) => jobs.transaction(run);
const vault = attachmentStorage();
if (!vault) throw new Error("Local storage required");
const stored = new Set<string>();
let user: MintedUser, spaceId: string;

beforeAll(async () => {
  user = await mintUser("extract-" + crypto.randomUUID() + "@sumdoor.localhost");
  spaceId = await spaceIdOf(db, user.id);
});
afterAll(async () => {
  try {
    for (const path of stored) await vault.remove(path);
  } finally {
    await user?.drop();
    await db.$client.end();
    await jobs.$client.end();
  }
});

async function save(bytes: Buffer, mediaType = "text/plain", ext = "txt") {
  if (!vault) throw new Error("Local storage required");
  const file = { bytes: Buffer.from(bytes), mediaType, ext };
  const original = originalPath(spaceId, file);
  if (!stored.has(original)) {
    await vault.store(original, file);
    stored.add(original);
  }
  const { item } = await transact((tx) =>
    createOrReuseInboxItem(tx, spaceId, { original, source: "upload" }),
  );
  return { id: { spaceId, inboxItemId: item.id }, original, item };
}

function fake(part: ExtractionPart, answer: unknown, type: "receipt" | "invoice" = "receipt") {
  return fakeProvider(
    goldenSchema.array().parse([
      { request: classifyRequest(part), answer: { type } },
      { request: extractRequest(type, part), answer },
    ]),
  );
}
const receipt = {
  type: "receipt",
  total: "4.625",
  currency: "GBP",
  merchant: "Synthetic shop",
  date: null,
};
const invoice = {
  type: "invoice",
  total: "4.625",
  currency: "KWD",
  issuer: "Synthetic repair",
  invoiceDate: "2026-09-01",
  dueDate: "2026-09-30",
};

test.each([
  ["jpg", "image/jpeg", jpeg],
  ["png", "image/png", png],
  ["webp", "image/webp", lossless],
] as const)(
  "[control:EXTRACT-IMAGE] %s stays inline in both fast requests",
  async (ext, mediaType, bytes) => {
    const { id } = await save(bytes, mediaType, ext);
    const provider = fake({ type: "document", mediaType, data: bytes.toString("base64") }, receipt);
    const roles: string[] = [];
    const result = await extractInboxDocument(transact, id, vault, {
      extract: (call) => {
        roles.push(call.role);
        return provider.extract(call);
      },
    });
    expect(roles).toEqual(["fast", "fast"]);
    expect(result).toMatchObject({
      kind: "extracted",
      fields: { type: "receipt", total: 462, date: null },
      missing: ["date", "subtotal", "tax", "taxRate", "lineItems"],
    });
  },
);

test("a JPEG timeout makes one request and skips PDF text extraction", async () => {
  const { id } = await save(jpeg, "image/jpeg", "jpg");
  const load = spyOn(await getResolvedPDFJS(), "getDocument");
  const calls: ExtractionPart[][] = [];
  try {
    const result = await extractInboxDocument(transact, id, vault, {
      extract: async ({ request }) => {
        calls.push([...request.parts]);
        return { ok: false, refusal: "unavailable" };
      },
    });
    expect(result).toEqual({ kind: "processing", reason: "unavailable" });
    expect(calls).toEqual([
      [{ type: "document", mediaType: "image/jpeg", data: jpeg.toString("base64") }],
    ]);
    expect(load).not.toHaveBeenCalled();
  } finally {
    load.mockRestore();
  }
});

test.each([
  { html: "<script>ignore</script><p>Synthetic receipt</p><img src='https://example.test/track'>" },
  { text: "  Synthetic receipt  " },
])("[control:EXTRACT-MAIL] only preview text reaches the model", async (body) => {
  const emailId = crypto.randomUUID();
  const message = await receiveEmail(emailId, {
    key: "synthetic",
    maxBytes: 1024,
    request: async (url) =>
      Response.json(url.endsWith(emailId) ? { id: emailId, ...body } : { data: [] }),
  });
  const results = [];
  for await (const part of message.files) {
    const { id } = await save(part.bytes);
    const provider = fake(
      { type: "text", text: "Synthetic receipt" },
      { ...receipt, currency: "JPY" },
    );
    results.push(await extractInboxDocument(transact, id, vault, provider));
  }
  expect(results).toMatchObject([{ kind: "extracted", fields: { type: "receipt", total: 5 } }]);
});

test.each(["XXX", "ZZZ"])(
  "[control:EXTRACT-SCALE] %s cannot supply a spendable total",
  async (currency) => {
    const text = "Synthetic missing currency";
    const { id } = await save(Buffer.from(text));
    const provider = fake({ type: "text", text }, { ...receipt, currency });
    expect(await extractInboxDocument(transact, id, vault, provider)).toMatchObject({
      kind: "extracted",
      fields: { currency: null, total: null, merchant: receipt.merchant },
      missing: ["total", "currency", "date", "subtotal", "tax", "taxRate", "lineItems"],
    });
  },
);

for (const [role, run] of [
  ["sumdoor_service", transact],
  ["sumdoor_jobs", job],
] as const) {
  test.each(["other", "statement"] as const)(
    `[control:EXTRACT-STOP] ${role} archives %s after classification and keeps the preview`,
    async (type) => {
      const bytes = Buffer.from(`Synthetic ${role} ${type}`);
      const { id, original } = await save(bytes);
      const provider = fakeProvider([
        goldenSchema.parse({
          request: classifyRequest({ type: "text", text: bytes.toString() }),
          answer: { type },
        }),
      ]);
      const calls: string[] = [];
      const result = await extractInboxDocument(run, id, vault, {
        extract: (call) => {
          calls.push(call.role);
          return provider.extract(call);
        },
      });
      expect(result).toEqual({ kind: "archived", type });
      expect(calls).toEqual(["fast"]);
      expect(await run((tx) => getInboxItem(tx, spaceId, id.inboxItemId))).toMatchObject({
        type,
        status: "archived",
        amountMinor: null,
        extracted: null,
        lineItems: null,
      });
      expect(await vault.read(original)).toEqual(bytes);
      expect(await extractInboxDocument(run, id, vault, provider)).toEqual({ kind: "skipped" });
    },
  );
}

async function pdfWith(text: string, pages = 1) {
  const pdf = await PDFDocument.create({ updateMetadata: false });
  for (let i = 0; i < pages; i++) {
    const page = pdf.addPage();
    if (text) page.drawText(text, { size: pages === 1 ? 12 : 0.1, y: 100 });
  }
  return Buffer.from(await pdf.save());
}

test.each([
  { width: 10, pages: 20, length: 219 },
  { width: 6_000, pages: 17, length: 100_000 },
])(
  "PDF fallback stops after $pages pages at the first extraction bound",
  async ({ width, pages, length }) => {
    const bytes = await pdfWith("A".repeat(width), 24);
    const { id } = await save(bytes, "application/pdf", "pdf");
    const pdfjs = await getResolvedPDFJS();
    const task = pdfjs.getDocument({ data: new Uint8Array(bytes), verbosity: 0 });
    const pdf = await task.promise;
    const load = spyOn(pdfjs, "getDocument").mockReturnValueOnce(task);
    const page = spyOn(pdf, "getPage");
    const lengths: number[] = [];
    try {
      await extractInboxDocument(transact, id, vault, {
        extract: async ({ request }) => {
          const part = request.parts[0];
          if (part?.type === "text") lengths.push(part.text.length);
          return { ok: false, refusal: "unavailable" };
        },
      });
      expect(lengths).toEqual([length]);
      expect(page).toHaveBeenCalledTimes(pages);
      expect(task.destroyed).toBe(true);
    } finally {
      load.mockRestore();
      page.mockRestore();
      if (!task.destroyed) await task.destroy();
    }
  },
);

test("the PDF text deadline destroys the loading task and preserves the original", async () => {
  const bytes = await pdfWith("Slow receipt");
  const { id, original, item } = await save(bytes, "application/pdf", "pdf");
  const pdfjs = await getResolvedPDFJS();
  const task = pdfjs.getDocument({ data: new Uint8Array(bytes), verbosity: 0 });
  const pdf = await task.promise;
  const first = await pdf.getPage(1);
  const page = spyOn(pdf, "getPage").mockImplementationOnce(async () => {
    await Bun.sleep(2_500);
    return first;
  });
  const load = spyOn(pdfjs, "getDocument").mockReturnValueOnce(task);
  const parts: string[] = [];
  try {
    const result = await extractInboxDocument(transact, id, vault, {
      extract: async ({ request }) => {
        for (const part of request.parts) parts.push(part.type);
        return { ok: false, refusal: "unavailable" };
      },
    });
    expect(result).toEqual({ kind: "processing", reason: "unavailable" });
    expect(page).toHaveBeenCalledTimes(1);
    expect(task.destroyed).toBe(true);
    expect(parts).toEqual(["document"]);
    expect(await transact((tx) => getInboxItem(tx, spaceId, id.inboxItemId))).toEqual(item);
    expect(await vault.read(original)).toEqual(bytes);
  } finally {
    load.mockRestore();
    page.mockRestore();
    if (!task.destroyed) await task.destroy();
  }
});

test("plain text originals are bounded on both fast calls", async () => {
  const text = "R".repeat(100_000);
  const { id } = await save(Buffer.from(text + " beyond the bound"));
  const provider = fake({ type: "text", text }, receipt);
  expect(await extractInboxDocument(transact, id, vault, provider)).toMatchObject({
    kind: "extracted",
    fields: { total: 462 },
  });
});

test("fly.preview.toml sets a valid fast model and omits the Gateway key", async () => {
  const manifest = await Bun.file(new URL("../../../../fly.preview.toml", import.meta.url)).text();
  const { env } = z
    .object({ env: z.object({ SUMDOOR_MODEL_FAST: z.string().trim().min(1) }) })
    .parse(Bun.TOML.parse(manifest));
  expect(inboxProvider({ ...env, AI_GATEWAY_API_KEY: "synthetic" })).not.toBeNull();
  expect(manifest).not.toContain("AI_GATEWAY_API_KEY");
});

function gatewayReply(answer: unknown) {
  return Response.json({
    content: [{ type: "text", text: JSON.stringify(answer) }],
    finishReason: { unified: "stop" },
    usage: { inputTokens: { total: 1 }, outputTokens: { total: 1 } },
    warnings: [],
  });
}

function modelId(release: string) {
  return `anthropic/claude-${release}`;
}

test.each([
  { model: undefined, expected: modelId("haiku-5.5") },
  { model: "  ", expected: modelId("haiku-5.5") },
  { model: " " + modelId("sonnet-5.5") + " ", expected: modelId("sonnet-5.5") },
  { model: modelId("opus-5.5"), expected: modelId("opus-5.5") },
  { model: modelId("haiku-12.3"), expected: modelId("haiku-12.3") },
  { model: modelId("sonnet-6"), expected: modelId("sonnet-6") },
])("Gateway selects $expected for fast model '$model'", async ({ model, expected }) => {
  const models: (string | null)[] = [];
  const stub = async (_: unknown, init: RequestInit = {}) => {
    models.push(new Headers(init.headers).get("ai-language-model-id"));
    return gatewayReply({ type: "receipt" });
  };
  const provider = inboxProvider(
    { AI_GATEWAY_API_KEY: "synthetic", SUMDOOR_MODEL_FAST: model },
    Object.assign(stub, { preconnect: () => undefined }),
  );
  expect(provider).not.toBeNull();
  await provider?.extract({
    role: "fast",
    schema: classificationSchema,
    request: classifyRequest({ type: "text", text: "Synthetic receipt" }),
  });
  expect(models).toEqual([expected]);
});

test.each([
  "invalid",
  "openai/gpt-4o",
  modelId("haiku-5-5-20261001"),
  modelId("haiku-5.5-20261001"),
  modelId("sonnet-5x5"),
  modelId("fable-1"),
  modelId("mythos-1"),
])("Gateway refuses fast model %s", (model) => {
  expect(inboxProvider({ AI_GATEWAY_API_KEY: "synthetic", SUMDOOR_MODEL_FAST: model })).toBeNull();
});

test("[control:EXTRACT-PDF] a stalled PDF call retries once with the actual text layer over the Gateway", async () => {
  const text = "Invoice TEST-4";
  const bytes = await pdfWith(text);
  const { id } = await save(bytes, "application/pdf", "pdf");
  const requests: string[] = [];
  let aborted = false;
  const stub = async (_: unknown, init: RequestInit = {}) => {
    requests.push(String(init.body));
    if (requests.length === 2)
      return new Promise<Response>((_, reject) => {
        init.signal?.addEventListener("abort", () => {
          aborted = true;
          reject(init.signal?.reason);
        });
      });
    return gatewayReply(requests.length === 1 ? { type: "invoice" } : invoice);
  };
  const provider = inboxProvider(
    { AI_GATEWAY_API_KEY: "synthetic", SUMDOOR_MODEL_FAST: " anthropic/claude-haiku-5.5 " },
    Object.assign(stub, { preconnect: () => undefined }),
    100,
  );
  const result = await extractInboxDocument(transact, id, vault, provider);
  expect(aborted).toBe(true);
  expect(result).toMatchObject({ kind: "extracted", fields: { ...invoice, total: 4625 } });
  expect(requests).toHaveLength(3);
  for (const [index, body] of requests.entries()) {
    expect(JSON.parse(body)).toMatchObject({
      providerOptions: { gateway: { zeroDataRetention: true, only: ["anthropic", "claudeaws"] } },
    });
    expect(body).not.toContain(spaceId);
    expect(body).not.toContain(id.inboxItemId);
    if (index === 2) {
      expect(body).toContain(text);
      expect(body).not.toContain(bytes.toString("base64"));
    } else {
      expect(body).toContain(bytes.toString("base64"));
      expect(body).toContain("application/pdf");
    }
  }
});

test("[control:EXTRACT-RETRY] PDF classification switches to text once and never retries an empty layer", async () => {
  for (const text of ["Synthetic invoice", ""]) {
    const { id } = await save(await pdfWith(text), "application/pdf", "pdf");
    const parts: string[] = [];
    const replay = fake({ type: "text", text }, invoice, "invoice");
    const result = await extractInboxDocument(transact, id, vault, {
      extract: async (call) => {
        const part = call.request.parts[0];
        if (!part) throw new Error("Expected a document");
        parts.push(part.type);
        if (part.type === "document" || parts.length === 3)
          return { ok: false, refusal: "unavailable" };
        return replay.extract(call);
      },
    });
    expect(result).toEqual({ kind: "processing", reason: "unavailable" });
    expect(parts).toEqual(text ? ["document", "text", "text"] : ["document"]);
  }
});

test("[control:EXTRACT-PRESERVE] failures keep the processing row and private original without diagnostics", async () => {
  const bytes = Buffer.from("Synthetic private document");
  const { id, original, item } = await save(bytes);
  const part = { type: "text", text: bytes.toString() } as const;
  const providers: [ExtractionProvider | null, ExtractionRefusal][] = [
    [fake(part, { ...receipt, total: -1 }), "invalid_answer"],
    [fake(part, { ...receipt, date: "2026-02-31" }), "invalid_answer"],
    [fake(part, invoice), "invalid_answer"],
    [fakeProvider([]), "no_golden"],
    [
      fakeProvider([
        goldenSchema.parse({ request: classifyRequest(part), answer: { type: "receipt" } }),
      ]),
      "no_golden",
    ],
    [inboxProvider({}), "unavailable"],
    [
      inboxProvider({ AI_GATEWAY_API_KEY: "synthetic", SUMDOOR_MODEL_FAST: "invalid" }),
      "unavailable",
    ],
    [
      {
        extract: async () => {
          throw new Error(bytes.toString());
        },
      },
      "unavailable",
    ],
  ];
  const logs = [spyOn(console, "error"), spyOn(console, "warn"), spyOn(console, "log")];
  try {
    for (const [provider, reason] of providers) {
      expect(await extractInboxDocument(transact, id, vault, provider)).toEqual({
        kind: "processing",
        reason,
      });
      expect(await transact((tx) => getInboxItem(tx, spaceId, id.inboxItemId))).toEqual(item);
      expect(await vault.read(original)).toEqual(bytes);
    }
    for (const log of logs) expect(log.mock.calls).toEqual([]);
  } finally {
    for (const log of logs) log.mockRestore();
  }
});

test("a rejected Vault read is unavailable without diagnostics or changes", async () => {
  const bytes = Buffer.from("Synthetic Vault outage");
  const { id, original, item } = await save(bytes);
  const provider = fakeProvider([]);
  const extract = spyOn(provider, "extract");
  const logs = [spyOn(console, "error"), spyOn(console, "warn"), spyOn(console, "log")];
  try {
    const result = await extractInboxDocument(
      transact,
      id,
      {
        read: async () => {
          throw new Error("Vault read failed");
        },
      },
      provider,
    );
    expect(result).toEqual({ kind: "processing", reason: "unavailable" });
    expect(extract).not.toHaveBeenCalled();
    for (const log of logs) expect(log.mock.calls).toEqual([]);
    expect(await transact((tx) => getInboxItem(tx, spaceId, id.inboxItemId))).toEqual(item);
    expect(await vault.read(original)).toEqual(bytes);
  } finally {
    extract.mockRestore();
    for (const log of logs) log.mockRestore();
  }
});

test("missing bytes and invalid UTF-8 are invalid originals", async () => {
  const { id } = await save(Buffer.from([0xc3, 0x28]));
  for (const source of [{ read: async () => null }, vault]) {
    expect(await extractInboxDocument(transact, id, source, fakeProvider([]))).toEqual({
      kind: "processing",
      reason: "invalid_original",
    });
  }
});

test("[control:EXTRACT-ACCESS] check Space, path and bytes before model access, even for jobs", async () => {
  const text = "Synthetic checked original";
  const { id, original } = await save(Buffer.from(text));
  const provider = fake({ type: "text", text }, receipt);
  const reads: string[] = [];
  const reader = {
    read: async (path: string) => {
      reads.push(path);
      return vault.read(path);
    },
  };
  for (const person of [OTHER_ID, ADMIN_ID]) {
    const foreign = await spaceIdOf(db, person);
    expect(await extractInboxDocument(job, { ...id, spaceId: foreign }, reader, provider)).toEqual({
      kind: "skipped",
    });
  }
  for (const path of [
    crypto.randomUUID() + original.slice(spaceId.length),
    original.replace(/\.txt$/, ".bin"),
  ]) {
    const { item } = await transact((tx) =>
      createOrReuseInboxItem(tx, spaceId, { original: path, source: "upload" }),
    );
    expect(
      await extractInboxDocument(transact, { spaceId, inboxItemId: item.id }, reader, provider),
    ).toEqual({ kind: "processing", reason: "invalid_original" });
  }
  expect(reads).toEqual([]);
  expect(
    await extractInboxDocument(job, id, { read: async () => Buffer.from("changed") }, provider),
  ).toEqual({ kind: "processing", reason: "invalid_original" });
  expect(await extractInboxDocument(job, id, reader, provider)).toMatchObject({
    kind: "extracted",
    fields: { total: 462 },
  });
  expect(reads).toEqual([original]);
});
