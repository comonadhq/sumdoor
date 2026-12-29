import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

import { PDFDocument } from "@cantoo/pdf-lib";
import { createOrReuseInboxItem, getInboxItem, inboxItemByPath } from "@sumdoor/db/queries/inbox";
import {
  activities,
  inboxItems,
  providerWebhooksInPrivate,
  transactions,
} from "@sumdoor/db/schema";
import { classificationSchema, classifyRequest, extractRequest } from "@sumdoor/documents";
import { retryFields, smartRequest } from "@sumdoor/documents/merge";
import { answers, quality, SMART_THRESHOLD } from "@sumdoor/documents/quality";
import type { ChildSpec } from "@sumdoor/jobs";
import {
  type ExtractionPart,
  type ExtractionProvider,
  type ExtractionRefusal,
  fakeProvider,
  goldenSchema,
} from "@sumdoor/llm";
import { and, eq, inArray } from "drizzle-orm";
import { getResolvedPDFJS } from "unpdf";
import { z } from "zod";

import replies from "../../../../../../packages/documents/goldens/cascade-answers.json";
import corpus from "../../../../../../packages/documents/goldens/cascade-labels.json";
import profile from "../../../../../../packages/documents/goldens/cascade-profile.json";
import {
  ADMIN_ID,
  contextFor,
  loginAs,
  type MintedUser,
  mintUser,
  openDatabase,
  OTHER_ID,
  OWNER_ID,
  spaceIdOf,
  userPrincipal,
} from "../../../__tests__/harness";
import { asService, rlsContextStatement } from "../../../api/roles";
import type { WithServiceTransaction } from "../../../trpc/init";
import { profileRouter } from "../../../trpc/routers/profile";
import { currentInboxAddress } from "../../access/read-contracts";
import { providerCallbackKey, storeProviderCallback } from "../../connections/write-contracts";
import { ActivityConsumerFailureError } from "../../emission";
import {
  createGuardedExplicitContext,
  createRecordedTransaction,
  type InternalApiCaller,
  type JobChildWaiter,
} from "../../jobs/context";
import { jpeg, lossless, png } from "../../ledger/__tests__/attachment-fixtures";
import { attachmentStorage } from "../../ledger/transaction-attachments";
import { registerActivityConsumer } from "../../notifications/events";
import { inboxProvider } from "../env";
import { extractInboxDocument } from "../extraction";
import { ingest, type Receiving } from "../ingest";
import { run as runIngest } from "../jobs/ingest";
import { invoiceGroup, invoicesForBackfill } from "../read-contracts";
import { receiveEmail } from "../receive";
import { type Files, originalPath, type Vault } from "../upload";

const db = openDatabase();
const maintenance = openDatabase(loginAs("postgres", "postgres"));
const callbackKeys: string[] = [];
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
  const caller = profileRouter.createCaller(contextFor(db, userPrincipal(user.id, spaceId)));
  const profile = await caller.update({ homeCountry: "GB", baseCurrency: "GBP" });
  expect(profile.onboardedAt).not.toBeNull();
  expect(profile.space.homeCountry).toBe("GB");
});
afterAll(async () => {
  try {
    await maintenance
      .delete(providerWebhooksInPrivate)
      .where(inArray(providerWebhooksInPrivate.idempotencyKey, callbackKeys));
    for (const path of stored) await vault.remove(path);
  } finally {
    await user?.drop();
    await db.$client.end();
    await jobs.$client.end();
    await maintenance.$client.end();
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
  const fixtures = [
    { request: classifyRequest(part), answer: { type } },
    { request: extractRequest(type, part), answer },
  ];
  const parsed = answers[type].safeParse(answer);
  if (parsed.success) {
    const units = new Map([
      ["GBP", 2],
      ["JPY", 0],
      ["KWD", 3],
    ]);
    if (quality(parsed.data, units) < SMART_THRESHOLD)
      fixtures.push({ request: smartRequest(type, part), answer });
    const retry = retryFields(parsed.data, units);
    if (retry) fixtures.push({ request: retry.request(part), answer: {} });
  }
  return fakeProvider(goldenSchema.array().parse(fixtures));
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
  "[control:EXTRACT-IMAGE] %s stays inline through escalation and retry",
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
    expect(roles).toEqual(["fast", "fast", "smart", "smart"]);
    expect(result).toMatchObject({
      kind: "extracted",
      fields: { type: "receipt", total: 462, date: null },
      missing: ["date", "subtotal", "tax", "taxRate", "lineItems"],
    });
  },
);

test("a JPEG timeout makes one request and skips PDF text extraction", async () => {
  const image = Buffer.concat([jpeg, Buffer.from("timeout")]);
  const { id } = await save(image, "image/jpeg", "jpg");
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
      [{ type: "document", mediaType: "image/jpeg", data: image.toString("base64") }],
    ]);
    expect(load).not.toHaveBeenCalled();
  } finally {
    load.mockRestore();
  }
});

test.each([
  { html: "<script>ignore</script><p>Synthetic receipt</p><img src='https://example.test/track'>" },
  { text: "  Synthetic receipt B  " },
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
      { type: "text", text: body.text?.trim() ?? "Synthetic receipt" },
      { ...receipt, currency: "JPY" },
    );
    results.push(await extractInboxDocument(transact, id, vault, provider));
  }
  expect(results).toMatchObject([{ kind: "extracted", fields: { type: "receipt", total: 5 } }]);
});

test.each(["XXX", "ZZZ"])(
  "[control:EXTRACT-SCALE] %s cannot supply a spendable total",
  async (currency) => {
    const text = "Synthetic missing currency " + currency;
    const { id } = await save(Buffer.from(text));
    const provider = fake({ type: "text", text }, { ...receipt, currency });
    expect(await extractInboxDocument(transact, id, vault, provider)).toMatchObject({
      kind: "extracted",
      fields: { currency: null, total: null, merchant: receipt.merchant },
      missing: ["total", "currency", "date", "subtotal", "tax", "taxRate", "lineItems"],
    });
  },
);

for (const path of ["direct", "worker"] as const) {
  test.each(["other", "statement"] as const)(
    `[control:EXTRACT-STOP] ${path} archives %s after classification and keeps the preview`,
    async (type) => {
      const bytes = Buffer.from(`Synthetic ${path} ${type}`);
      const { id, original } = await save(bytes);
      const provider = fakeProvider([
        goldenSchema.parse({
          request: classifyRequest({ type: "text", text: bytes.toString() }),
          answer: { type },
        }),
      ]);
      const calls: string[] = [];
      const model: ExtractionProvider = {
        extract: (call) => {
          calls.push(call.role);
          return provider.extract(call);
        },
      };
      if (path === "worker") {
        await runUpload(id, model);
        await runUpload(id, model);
      } else {
        expect(await extractInboxDocument(transact, id, vault, model)).toEqual({
          kind: "archived",
          type,
        });
        expect(await extractInboxDocument(transact, id, vault, model)).toEqual({ kind: "skipped" });
      }
      expect(calls).toEqual(["fast"]);
      expect(await read(id.inboxItemId)).toMatchObject({
        type,
        status: "archived",
        amountMinor: null,
        extracted: null,
        lineItems: null,
      });
      expect(await vault.read(original)).toEqual(bytes);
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

test.each(["fly.toml", "fly.preview.toml"])(
  "%s sets both model IDs and omits the Gateway key",
  async (file) => {
    const manifest = await Bun.file(new URL("../../../../" + file, import.meta.url)).text();
    const { env } = z
      .object({
        env: z.object({
          SUMDOOR_MODEL_FAST: z.literal(modelId("haiku-5.5")),
          SUMDOOR_MODEL_SMART: z.literal(modelId("sonnet-5.5")),
        }),
      })
      .parse(Bun.TOML.parse(manifest));
    expect(inboxProvider({ ...env, AI_GATEWAY_API_KEY: "synthetic" })).not.toBeNull();
    expect(manifest).not.toContain("AI_GATEWAY_API_KEY");
  },
);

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
])("Gateway selects $expected for the fast model '$model'", async ({ model, expected }) => {
  const models: (string | null)[] = [];
  const stub = async (_: unknown, init: RequestInit = {}) => {
    models.push(new Headers(init.headers).get("ai-language-model-id"));
    return gatewayReply({ type: "receipt" });
  };
  const provider = inboxProvider(
    { AI_GATEWAY_API_KEY: "synthetic", SUMDOOR_MODEL_FAST: model, SUMDOOR_MODEL_SMART: model },
    Object.assign(stub, { preconnect: () => undefined }),
  );
  expect(provider).not.toBeNull();
  for (const role of ["fast", "smart"] as const) {
    await provider?.extract({
      role,
      schema: classificationSchema,
      request: classifyRequest({ type: "text", text: "Synthetic receipt" }),
    });
  }
  expect(models).toEqual([expected, model?.trim() || modelId("sonnet-5.5")]);
});

test.each([
  "invalid",
  "openai/gpt-4o",
  modelId("haiku-5-5-20261001"),
  modelId("haiku-5.5-20261001"),
  modelId("sonnet-5x5"),
  modelId("haiku-3.5"),
  modelId("fable-1"),
  modelId("mythos-1"),
])("Gateway refuses either model %s", (model) => {
  expect(inboxProvider({ AI_GATEWAY_API_KEY: "synthetic", SUMDOOR_MODEL_FAST: model })).toBeNull();
  expect(inboxProvider({ AI_GATEWAY_API_KEY: "synthetic", SUMDOOR_MODEL_SMART: model })).toBeNull();
});

test("[control:EXTRACT-PDF] a stalled PDF call retries once with the actual text layer over the Gateway", async () => {
  const text = "Invoice TEST-4";
  const bytes = await pdfWith(text);
  const { id } = await save(bytes, "application/pdf", "pdf");
  const requests: string[] = [];
  const models: (string | null)[] = [];
  let aborted = false;
  const stub = async (_: unknown, init: RequestInit = {}) => {
    requests.push(String(init.body));
    models.push(new Headers(init.headers).get("ai-language-model-id"));
    if (requests.length === 2)
      return new Promise<Response>((_, reject) => {
        init.signal?.addEventListener("abort", () => {
          aborted = true;
          reject(init.signal?.reason);
        });
      });
    return gatewayReply(
      requests.length === 1 ? { type: "invoice" } : requests.length === 3 ? invoice : {},
    );
  };
  const provider = inboxProvider(
    { AI_GATEWAY_API_KEY: "synthetic", SUMDOOR_MODEL_FAST: " anthropic/claude-haiku-5.5 " },
    Object.assign(stub, { preconnect: () => undefined }),
    100,
  );
  const result = await extractInboxDocument(transact, id, vault, provider);
  expect(aborted).toBe(true);
  expect(result).toMatchObject({ kind: "extracted", fields: { ...invoice, total: 4625 } });
  expect(requests).toHaveLength(4);
  expect(models).toEqual([
    modelId("haiku-5.5"),
    modelId("haiku-5.5"),
    modelId("haiku-5.5"),
    modelId("sonnet-5.5"),
  ]);
  for (const [index, body] of requests.entries()) {
    expect(JSON.parse(body)).toMatchObject({
      providerOptions: { gateway: { zeroDataRetention: true, only: ["anthropic", "claudeaws"] } },
    });
    expect(body).not.toContain(spaceId);
    expect(body).not.toContain(id.inboxItemId);
    if (index >= 2) {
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
  const provider = fake({ type: "text", text }, { ...receipt, merchant: "SQ *BLUE TIT CAFE" });
  const reads: string[] = [];
  const reader = {
    read: async (path: string) => {
      reads.push(path);
      return vault.read(path);
    },
  };
  for (const person of [OTHER_ID, ADMIN_ID]) {
    const foreign = await spaceIdOf(db, person);
    await runUpload({ ...id, spaceId: foreign }, provider, reader);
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
  await expect(
    runUpload(id, provider, { read: async () => Buffer.from("changed") }),
  ).rejects.toThrow("invalid_original");
  await runUpload(id, provider, reader);
  expect(await read(id.inboxItemId)).toMatchObject({
    status: "pending",
    amountMinor: 462,
    merchantGuess: "Blue Tit",
    extracted: { merchantEvidence: { resolved: true, canonicalName: "Blue Tit" } },
  });
  expect(reads).toEqual([original]);
});

const labels = z
  .array(
    z.strictObject({ id: z.string(), text: z.string(), expected: z.record(z.string(), z.json()) }),
  )
  .parse(corpus);
const profileSchema = z.strictObject({
  kind: z.literal("synthetic-replay"),
  reviewer: z.string().trim().min(1),
  models: z.strictObject({
    fast: z.literal("anthropic/claude-haiku-5.5"),
    smart: z.literal("anthropic/claude-sonnet-5.5"),
  }),
  requestVersion: z.literal(2),
  corpusSha256: z.string(),
  metrics: z.record(
    z.string(),
    z.strictObject({
      samples: z.int().positive(),
      correct: z.int().nonnegative(),
      minimum: z.literal(1),
    }),
  ),
});

function evaluate(input: unknown, predictions: Map<string, Record<string, unknown>>) {
  const parsed = profileSchema.safeParse(input);
  if (!parsed.success) throw new Error("Missing or invalid cascade profile");
  const digest = createHash("sha256")
    .update(JSON.stringify([corpus, replies]))
    .digest("hex");
  if (digest !== parsed.data.corpusSha256) throw new Error("Corpus mismatch");
  const { metrics } = parsed.data;
  const keys = new Set(labels.flatMap((label) => Object.keys(label.expected)));
  if (keys.size !== Object.keys(metrics).length) throw new Error("Incomplete profile");
  for (const key of keys) {
    const metric = metrics[key];
    const cases = labels.filter(({ expected }) => Object.hasOwn(expected, key));
    const correct = cases.filter(({ expected, id }) =>
      isDeepStrictEqual(predictions.get(id)?.[key], expected[key]),
    ).length;
    if (
      !metric ||
      metric.samples !== cases.length ||
      metric.correct !== correct ||
      correct / cases.length < metric.minimum
    )
      throw new Error("Regression in " + key);
  }
  return keys.size;
}

const replay = fakeProvider(goldenSchema.array().parse(replies));
const read = (inboxItemId: string) => transact((tx) => getInboxItem(tx, spaceId, inboxItemId));
const audit = (inboxItemId: string) =>
  transact((tx) =>
    tx
      .select()
      .from(activities)
      .where(
        and(
          eq(activities.spaceId, spaceId),
          eq(activities.type, "receipt_extracted"),
          eq(activities.correlationId, inboxItemId),
        ),
      ),
  );
const uploadFiles: Files = { vault, maxBytes: 1024, check: async () => null };

function workerContext(
  correlationId: string,
  callApi: InternalApiCaller,
  triggerChildrenAndWait: JobChildWaiter = async () => {
    throw new Error("Unexpected child");
  },
) {
  return createGuardedExplicitContext({
    correlationId,
    runTransaction: createRecordedTransaction({ transact: job, correlationId }),
    signal: new AbortController().signal,
    log: { info: () => {}, error: () => {} },
    triggerTask: async () => {
      throw new Error("Unexpected task");
    },
    triggerChildrenAndWait,
    callApi,
  });
}

function runUpload(
  id: { spaceId: string; inboxItemId: string },
  provider: ExtractionProvider,
  options: { triggerChildrenAndWait?: JobChildWaiter; read?: Vault["read"] } = {},
) {
  const callApi: InternalApiCaller = async (procedure, input) => {
    expect([procedure, input]).toEqual(["inbox.ingestEmail", id]);
    const files = options.read
      ? { ...uploadFiles, vault: { ...uploadFiles.vault, read: options.read } }
      : uploadFiles;
    const result = await ingest(transact, id, undefined, files, provider);
    expect(result).toEqual({ spaceId: id.spaceId, itemIds: [id.inboxItemId] });
    return result;
  };
  return runIngest(id, workerContext(id.inboxItemId, callApi, options.triggerChildrenAndWait));
}

function registerMatch() {
  return registerActivityConsumer({
    event: "receipt.extracted",
    kind: "task",
    id: "inbox.match",
    payload: ({ envelope, event }) => ({
      spaceId: envelope.spaceId,
      inboxItemId: event.payload.inboxItemId,
    }),
  });
}

test.each(["success", "retry", "standalone"])(
  "receipt.extracted sends only IDs to inbox.match after commit on %s",
  async (scenario) => {
    const text = "Synthetic match " + scenario;
    const { id } = await save(Buffer.from(text));
    const source = fake({ type: "text", text }, receipt);
    const roles: string[] = [];
    const provider: ExtractionProvider = {
      extract(call) {
        roles.push(call.role);
        return source.extract(call);
      },
    };
    const children: ChildSpec[] = [];
    const wait: JobChildWaiter = async (batch) => {
      children.push(...batch);
      expect((await read(id.inboxItemId))?.status).toBe("pending");
      expect(await audit(id.inboxItemId)).toHaveLength(1);
      if (scenario === "retry" && children.length === 1) throw new Error("Temporary failure");
      return {
        outcomes: [{ entityId: spaceId, ok: true, runId: "match", output: id }],
        failedEntityIds: [],
      };
    };
    const stop = registerMatch();
    try {
      if (scenario === "retry") {
        await expect(
          runUpload(id, provider, { triggerChildrenAndWait: wait }),
        ).rejects.toBeInstanceOf(ActivityConsumerFailureError);
        expect(children).toHaveLength(1);
      }
      if (scenario === "standalone")
        await extractInboxDocument(transact, id, vault, provider, { triggerChildrenAndWait: wait });
      else await runUpload(id, provider, { triggerChildrenAndWait: wait });
      const [first] = children;
      if (!first) throw new Error("Missing child task");
      expect(first).toEqual({
        entityId: spaceId,
        id: "inbox.match",
        payload: id,
        idempotencyKey: expect.stringMatching(/^inbox\.match:[a-f0-9-]+:[a-f0-9]{64}$/),
      });
      expect(children).toEqual(scenario === "retry" ? [first, first] : [first]);
      expect(roles).toEqual(["fast", "fast", "smart", "smart"]);
      expect(await audit(id.inboxItemId)).toHaveLength(1);
    } finally {
      stop();
    }
  },
);

async function mailDocument(name: string) {
  const bytes = await pdfWith(name);
  const mediaType = "application/pdf";
  const path = originalPath(spaceId, { bytes, mediaType, ext: "pdf" });
  const data = bytes.toString("base64");
  return {
    bytes,
    path,
    data,
    model: fake({ type: "document", mediaType, data }, receipt),
    row: () => transact((tx) => inboxItemByPath(tx, spaceId, path)),
    metadata: {
      id: crypto.randomUUID(),
      content_type: mediaType,
      size: bytes.length,
      download_url: "https://cdn.resend.app/" + crypto.randomUUID(),
    },
  };
}

async function recordEmail(emailId: string) {
  await transact(async (tx) => {
    const address = await currentInboxAddress(tx, spaceId);
    if (!address) throw new Error("Missing address");
    await storeProviderCallback(tx, {
      provider: "resend",
      subjectRef: address.inboxSlug,
      eventType: "email.received",
      senderKey: emailId,
      payload: {
        type: "email.received",
        data: {
          email_id: emailId,
          message_id: emailId,
          from: "mail@example.test",
          to: [address.inboxSlug + "@inbox.sumdoor.com"],
        },
      },
    });
    callbackKeys.push(providerCallbackKey("resend", emailId));
  });
}

test.each([
  { failure: "refusal", position: "last" },
  { failure: "refusal", position: "first" },
  { failure: "missing original", position: "last" },
  { failure: "download", position: "last" },
  { failure: "download", position: "first" },
  { failure: "task failure", position: "first" },
  { failure: "failed inline consumer", position: "first" },
])(
  "receipt.extracted reaches both consumers despite a $failure on the $position attachment",
  async ({ failure, position }) => {
    const consumerFailed = failure === "task failure" || failure === "failed inline consumer";
    const emailId = crypto.randomUUID();
    await recordEmail(emailId);
    const good = await mailDocument("Good " + emailId);
    const sibling = await mailDocument("Retry " + emailId);
    const documents = position === "first" ? [sibling, good] : [good, sibling];
    let failing = true;
    let goodCalls = 0;
    const provider: ExtractionProvider = {
      extract: async (call) => {
        const part = call.request.parts[0];
        if (part?.type === "document" && part.data === good.data) {
          goodCalls++;
          return good.model.extract(call);
        }
        if (failing && failure === "refusal") return { ok: false, refusal: "unavailable" };
        return sibling.model.extract(call);
      },
    };
    const receiving: Receiving = {
      key: "synthetic",
      request: async (url) => {
        if (url.endsWith(emailId)) return Response.json({ id: emailId });
        if (url.endsWith("/attachments"))
          return Response.json({ data: documents.map((d) => d.metadata) });
        const doc = documents.find((d) => d.metadata.download_url === url);
        if (!doc || (failing && failure === "download" && doc === sibling))
          return new Response(null, { status: 503 });
        return new Response(new Uint8Array(doc.bytes), {
          headers: { "content-type": "application/pdf" },
        });
      },
    };
    const files: Files = {
      maxBytes: 10_000,
      check: async (bytes) => ({ bytes, mediaType: "application/pdf", ext: "pdf" }),
      vault: {
        ...uploadFiles.vault,
        read: async (path) =>
          failing && failure === "missing original" && path === sibling.path
            ? null
            : uploadFiles.vault.read(path),
        store: async (path, file) => {
          await uploadFiles.vault.store(path, file);
          stored.add(path);
        },
      },
    };
    const children: ChildSpec[] = [];
    const inline: string[] = [];
    const responses: unknown[] = [];
    const wait: JobChildWaiter = async (batch) => {
      children.push(...batch);
      if (failing && failure === "task failure" && children.length === 1) throw new Error("Retry");
      return {
        outcomes: [{ entityId: spaceId, ok: true, runId: "match", output: {} }],
        failedEntityIds: [],
      };
    };
    const callApi: InternalApiCaller = async (procedure, input) => {
      expect([procedure, input]).toEqual(["inbox.ingestEmail", { emailId }]);
      const result = await ingest(transact, { emailId }, receiving, files, provider);
      responses.push(result);
      return result;
    };
    const runEmail = () => runIngest({ emailId }, workerContext(emailId, callApi, wait));
    const stopTask = registerMatch();
    const stopInline = registerActivityConsumer({
      event: "receipt.extracted",
      kind: "inline",
      id: "test.mail",
      async run({ event }) {
        inline.push(z.guid().parse(event.payload.inboxItemId));
        if (failing && failure === "failed inline consumer" && inline.length === 1)
          throw new Error("Retry");
      },
    });
    try {
      if (consumerFailed)
        await expect(runEmail()).rejects.toBeInstanceOf(ActivityConsumerFailureError);
      else await expect(runEmail()).rejects.toThrow();
      expect(children).toHaveLength(consumerFailed ? 2 : 1);
      const ready = await good.row();
      if (!ready) throw new Error("Missing healthy attachment");
      expect(ready.status).toBe("pending");
      expect(await audit(ready.id)).toHaveLength(1);
      const first = children.at(-1);
      if (!first) throw new Error("Missing child task");
      expect(first).toEqual({
        id: "inbox.match",
        entityId: spaceId,
        payload: { spaceId, inboxItemId: ready.id },
        idempotencyKey: expect.stringMatching(/^inbox\.match:[a-f0-9-]+:[a-f0-9]{64}$/),
      });
      expect(inline.at(-1)).toBe(ready.id);
      const other = await sibling.row();
      if (consumerFailed) {
        if (!other) throw new Error("Missing first attachment");
        expect(inline).toEqual([other.id, ready.id]);
      } else {
        expect(responses).toEqual([{ spaceId, itemIds: [ready.id], failedCount: 1 }]);
        if (failure === "download") expect(other).toBeNull();
        else {
          if (!other) throw new Error("Missing failed attachment");
          expect(other.status).toBe("processing");
          expect(await vault.read(sibling.path)).toEqual(sibling.bytes);
          expect(await audit(other.id)).toHaveLength(0);
          await expect(runEmail()).rejects.toThrow("ingest_unavailable");
          expect(children).toEqual([first, first]);
        }
      }
      failing = false;
      if (failure === "refusal" && position === "last" && other) {
        await runUpload({ spaceId, inboxItemId: other.id }, provider, {
          triggerChildrenAndWait: wait,
        });
        expect(inline.at(-1)).toBe(other.id);
        expect(children.at(-1)?.payload).toEqual({ spaceId, inboxItemId: other.id });
      }
      const previous = children.splice(0);
      inline.length = 0;
      await runEmail();
      const recovered = await sibling.row();
      if (!recovered) throw new Error("Missing recovered attachment");
      expect(recovered.status).toBe("pending");
      const ids = position === "first" ? [recovered.id, ready.id] : [ready.id, recovered.id];
      expect(inline).toEqual(ids);
      expect(children.map((child) => child.payload)).toEqual(
        ids.map((inboxItemId) => ({ spaceId, inboxItemId })),
      );
      for (const child of previous) expect(children).toContainEqual(child);
      expect(goodCalls).toBe(4);
      for (const id of ids) expect(await audit(id)).toHaveLength(1);
    } finally {
      stopInline();
      stopTask();
    }
  },
);

test("[control:CASCADE-PROFILE] the actual ingest path meets every frozen field minimum", async () => {
  const predictions = new Map<string, Record<string, unknown>>();
  const seen: unknown[] = [];
  const stop = registerActivityConsumer({
    event: "receipt.extracted",
    kind: "inline",
    id: "test.invoice",
    async run({ event }) {
      const inboxItemId = z.guid().parse(event.payload.inboxItemId);
      seen.push({ event, row: await read(inboxItemId), audit: await audit(inboxItemId) });
    },
  });
  try {
    for (const { id: key, text, expected } of labels) {
      const { id } = await save(Buffer.from(text));
      const roles: string[] = [];
      const provider: ExtractionProvider = {
        extract: (call) => {
          roles.push(call.role);
          return replay.extract(call);
        },
      };
      await runUpload(id, provider);
      await ingest(transact, id, undefined, uploadFiles, provider);
      expect(roles).toEqual(
        key === "restore" ? ["fast", "fast", "smart", "smart"] : ["fast", "fast"],
      );
      const { inboxItemId } = id;
      const row = await read(inboxItemId);
      predictions.set(key, z.record(z.string(), z.json()).parse(row?.extracted));
      const payload = {
        inboxItemId,
        type: "invoice",
        amount: { amountMinor: expected.total, currency: expected.currency },
        date: expected.invoiceDate,
        dueDate: expected.dueDate,
        lineItems: expected.lineItems,
      };
      expect(seen.splice(0)).toMatchObject([
        {
          row: {
            status: "pending",
            type: "invoice",
            amountMinor: expected.total,
            currency: expected.currency,
            date: expected.invoiceDate,
            dueDate: expected.dueDate,
            lineItems: expected.lineItems,
            merchantGuess: null,
            extracted: {
              merchantEvidence: {
                resolved: false,
                merchantId: null,
                source: "descriptor",
                confidence: null,
              },
            },
          },
          event: {
            event: "receipt.extracted",
            keyParts: [inboxItemId, expect.stringMatching(/^[a-f0-9]{64}$/)],
            payload,
            undo: null,
          },
          audit: [
            { band: "audit", priority: 4, actorKind: "system", door: "job", undo: null, payload },
          ],
        },
      ]);
      expect(await audit(inboxItemId)).toHaveLength(1);
    }
    expect(
      await transact((tx) =>
        tx
          .select({ id: transactions.id })
          .from(transactions)
          .where(eq(transactions.spaceId, spaceId)),
      ),
    ).toEqual([]);
    expect(evaluate(profile, predictions)).toBe(13);
    expect(() => evaluate(undefined, predictions)).toThrow("Missing or invalid cascade profile");
    expect(() => evaluate({ ...profile, metrics: {} }, predictions)).toThrow("Incomplete profile");
    expect(() => evaluate({ ...profile, corpusSha256: "drift" }, predictions)).toThrow(
      "Corpus mismatch",
    );
    predictions.set("restore", { ...predictions.get("restore"), dueDate: null });
    expect(() => evaluate(profile, predictions)).toThrow("Regression in dueDate");
  } finally {
    stop();
  }
});

test.each([69, 70])(
  "[control:CASCADE-ROUTE] score %s selects the smart pass only below 70",
  async (score) => {
    const text = "Synthetic receipt " + score;
    const { id } = await save(Buffer.from(text));
    const part = { type: "text", text } as const;
    const answer = {
      ...receipt,
      date: null,
      subtotal: "4",
      tax: "0.625",
      confidence: { merchant: score === 69 ? 95 : 100 },
    };
    const provider = fake(part, answer);
    const instructions: string[] = [];
    const result = await extractInboxDocument(transact, id, vault, {
      extract: (call) => {
        instructions.push(call.request.instructions);
        return provider.extract(call);
      },
    });
    expect(result).toMatchObject({
      kind: "extracted",
      score,
      fields: { total: 462, subtotal: 400, tax: 62 },
    });
    expect(instructions.some((step) => step.includes("1. Locate"))).toBe(score === 69);
    expect(instructions.at(-1)).toContain("date, taxRate, lineItems.");
  },
);

test.each([1, 2, 3, 4, 5])(
  "[control:CASCADE-RECOVER] failure at call or commit %s preserves the original and retry emits once",
  async (step) => {
    const text = "Synthetic recovery " + step;
    const { id, original, item } = await save(Buffer.from(text));
    const provider = fake({ type: "text", text }, receipt);
    let call = 0;
    const failAtCommit: WithServiceTransaction = (work) =>
      transact(async (tx) => {
        const value = await work(tx);
        if (step === 5 && (await getInboxItem(tx, spaceId, id.inboxItemId))?.status === "pending")
          throw new Error("commit failed");
        return value;
      });
    await expect(
      ingest(failAtCommit, id, undefined, uploadFiles, {
        extract: async (request) =>
          ++call === step ? { ok: false, refusal: "unavailable" } : provider.extract(request),
      }),
    ).rejects.toThrow(step === 5 ? "commit failed" : "unavailable");
    expect(await read(id.inboxItemId)).toEqual(item);
    expect(await vault.read(original)).toEqual(Buffer.from(text));
    expect(await audit(id.inboxItemId)).toEqual([]);
    await Promise.all([
      ingest(transact, id, undefined, uploadFiles, provider),
      runUpload(id, provider),
    ]);
    expect(await read(id.inboxItemId)).toMatchObject({
      status: "pending",
      amountMinor: 462,
      currency: "GBP",
    });
    expect(await audit(id.inboxItemId)).toHaveLength(1);
  },
);

test("[control:CASCADE-SPACE] jobs and backfill keep both invoice identities in the owning Space", async () => {
  const ids: string[] = [];
  for (const part of ["A", "B"]) {
    const text = "Synthetic related invoice " + part;
    const { id } = await save(Buffer.from(text));
    ids.push(id.inboxItemId);
    const provider = fake(
      { type: "text", text },
      { ...invoice, invoiceNumber: "SYN-GROUP" },
      "invoice",
    );
    await runUpload(id, provider);
    await transact((tx) =>
      tx
        .update(inboxItems)
        .set({ status: "matched" })
        .where(and(eq(inboxItems.id, id.inboxItemId), eq(inboxItems.spaceId, spaceId))),
    );
    await runUpload(id, provider);
    expect((await read(id.inboxItemId))?.status).toBe("matched");
    expect(await audit(id.inboxItemId)).toHaveLength(1);
  }
  const group = ids.sort().map((inboxItemId) => ({ inboxItemId }));
  const due = group.map((row) => ({
    ...row,
    invoiceNumber: "SYN-GROUP",
    amountMinor: 4625,
    currency: "KWD",
    date: "2026-09-01",
    dueDate: "2026-09-30",
    merchantGuess: null,
    status: "matched",
  }));
  expect(await job((tx) => invoiceGroup(tx, spaceId, "SYN-GROUP"))).toEqual(group);
  expect(await job((tx) => invoicesForBackfill(tx, spaceId))).toEqual(expect.arrayContaining(due));
  for (const person of [user.id, OTHER_ID, ADMIN_ID]) {
    const own = await spaceIdOf(db, person);
    const allowed = person === user.id;
    await db.transaction(async (tx) => {
      await tx.execute(
        rlsContextStatement(userPrincipal(person, own, person === ADMIN_ID ? "aal2" : "aal1")),
      );
      expect(await invoiceGroup(tx, spaceId, "SYN-GROUP")).toEqual(allowed ? group : []);
      const facts = await invoicesForBackfill(tx, spaceId);
      expect(facts).toEqual(allowed ? expect.arrayContaining(due) : []);
    });
    if (!allowed) {
      expect(await job((tx) => invoiceGroup(tx, own, "SYN-GROUP"))).toEqual([]);
      expect(
        (await job((tx) => invoicesForBackfill(tx, own))).some((row) =>
          ids.includes(row.inboxItemId),
        ),
      ).toBe(false);
    }
  }
});

test("[control:CASCADE-MERCHANT] the resolved canonical name and evidence come from the owner Space", async () => {
  const owner = await spaceIdOf(db, OWNER_ID);
  const text = "Synthetic alias receipt";
  const bytes = Buffer.from(text);
  const original = originalPath(owner, { bytes, mediaType: "text/plain", ext: "txt" });
  const provider = fake({ type: "text", text }, { ...receipt, merchant: "Morning cafe" });
  const rollback = new Error("discard");
  await expect(
    transact(async (tx) => {
      const { item } = await createOrReuseInboxItem(tx, owner, { source: "upload", original });
      const id = { spaceId: owner, inboxItemId: item.id };
      await extractInboxDocument(
        (work) => tx.transaction(work),
        id,
        { read: async () => bytes },
        provider,
      );
      expect(await getInboxItem(tx, owner, item.id)).toMatchObject({
        merchantGuess: "Blue Tit",
        extracted: {
          merchant: "Morning cafe",
          merchantEvidence: {
            resolved: true,
            canonicalName: "Blue Tit",
            source: "exact",
            confidence: 95,
          },
        },
      });
      expect(
        await tx
          .select({ payload: activities.payload })
          .from(activities)
          .where(and(eq(activities.spaceId, owner), eq(activities.correlationId, item.id))),
      ).toMatchObject([{ payload: { merchantGuess: "Blue Tit" } }]);
      throw rollback;
    }),
  ).rejects.toBe(rollback);
});
