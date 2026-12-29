import { createHash } from "node:crypto";

import { getInboxItem, saveExtraction } from "@sumdoor/db/queries/inbox";
import { currencies, inboxItems } from "@sumdoor/db/schema";
import { classificationSchema, classifyRequest, extractRequest } from "@sumdoor/documents";
import { checkFields } from "@sumdoor/documents/checks";
import { merge, retryFields, smartRequest } from "@sumdoor/documents/merge";
import { answers, type Exponents, quality, SMART_THRESHOLD } from "@sumdoor/documents/quality";
import type {
  AnswerSchema,
  Extraction,
  ExtractionPart,
  ExtractionProvider,
  ExtractionRefusal,
  ExtractionRequest,
  ModelRole,
} from "@sumdoor/llm";
import { and, eq } from "drizzle-orm";
import type { PDFDocumentLoadingTask } from "unpdf/pdfjs";
import { z } from "zod";

import type { WithServiceTransaction } from "../../trpc/init";
import { emit } from "../emission";
import { merchantGuess } from "../enrichment/read-contracts";
import { createRecordedTransaction, type JobChildWaiter } from "../jobs/context";
import { inboxProvider } from "./env";
import { receiptEnvelope, receiptEvent } from "./jobs/ingest";
import { originalPath, type Vault } from "./upload";

const mediaTypes = new Map([
  ["txt", "text/plain"],
  ["pdf", "application/pdf"],
  ["jpg", "image/jpeg"],
  ["png", "image/png"],
  ["webp", "image/webp"],
]);

type Identity = { spaceId: string; inboxItemId: string };

// Source: DS-372.
const MAX_EXTRACTION_TEXT_CHARS = 100_000;
const MAX_PDF_TEXT_PAGES = 20;
const PDF_TEXT_TIMEOUT_MS = 2_000;

function textPart(value: string) {
  const text = value
    .slice(0, MAX_EXTRACTION_TEXT_CHARS)
    .replace(/[\uD800-\uDBFF]$/, "")
    .trim();
  return text ? ({ type: "text", text } as const) : null;
}

type Original =
  { ok: true; part: ExtractionPart } | { ok: false; reason: "invalid_original" | "unavailable" };

async function readOriginal(
  spaceId: string,
  path: string,
  vault: Pick<Vault, "read">,
): Promise<Original> {
  const invalid = { ok: false, reason: "invalid_original" } as const;
  const prefix = spaceId.toLowerCase() + "/inbox/";
  if (!path.startsWith(prefix)) return invalid;
  const ext = /^[a-f0-9]{64}\.([a-z]+)$/.exec(path.slice(prefix.length))?.[1];
  if (!ext) return invalid;
  const mediaType = mediaTypes.get(ext);
  if (!mediaType) return invalid;
  let bytes: Buffer | null;
  try {
    bytes = await vault.read(path);
  } catch {
    return { ok: false, reason: "unavailable" };
  }
  if (!bytes?.length || originalPath(spaceId, { bytes, mediaType, ext }) !== path) return invalid;
  if (mediaType === "text/plain") {
    try {
      const part = textPart(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
      return part ? { ok: true, part } : invalid;
    } catch {
      return invalid;
    }
  }
  return { ok: true, part: { type: "document", mediaType, data: bytes.toString("base64") } };
}

const textChunk = z.object({
  items: z.array(z.object({ str: z.string(), hasEOL: z.boolean() })),
});

async function readPages(task: PDFDocumentLoadingTask, expiresAt: number) {
  const pdf = await task.promise;
  let text = "";
  for (let number = 1; number <= Math.min(pdf.numPages, MAX_PDF_TEXT_PAGES); number++) {
    if (number > 1) text += "\n";
    if (text.length >= MAX_EXTRACTION_TEXT_CHARS) break;
    const page = await pdf.getPage(number);
    if (task.destroyed || performance.now() >= expiresAt) return null;
    const chunks = page.streamTextContent().getReader();
    try {
      for (;;) {
        const chunk = await chunks.read();
        if (task.destroyed || performance.now() >= expiresAt) return null;
        if (chunk.done) break;
        for (const item of textChunk.parse(chunk.value).items) {
          const line = item.hasEOL ? item.str + "\n" : item.str;
          text += line.slice(0, MAX_EXTRACTION_TEXT_CHARS - text.length);
          if (text.length === MAX_EXTRACTION_TEXT_CHARS) return textPart(text);
        }
      }
    } finally {
      chunks.releaseLock();
    }
  }
  return textPart(text);
}

async function textLayer(data: string): Promise<ExtractionPart | null> {
  const { getResolvedPDFJS } = await import("unpdf");
  const { getDocument } = await getResolvedPDFJS();
  const task = getDocument({
    data: new Uint8Array(Buffer.from(data, "base64")),
    useSystemFonts: true,
    verbosity: 0,
    useWorkerFetch: false,
  });
  const deadline = Promise.withResolvers<null>();
  const expiresAt = performance.now() + PDF_TEXT_TIMEOUT_MS;
  const timer = setTimeout(() => deadline.resolve(null), PDF_TEXT_TIMEOUT_MS);
  try {
    return await Promise.race([readPages(task, expiresAt), deadline.promise]);
  } finally {
    clearTimeout(timer);
    await task.destroy();
  }
}

function reader(provider: ExtractionProvider, original: ExtractionPart) {
  let part = original;
  return async function ask<Schema extends AnswerSchema>(
    schema: Schema,
    request: (part: ExtractionPart) => ExtractionRequest,
    role: ModelRole = "fast",
  ): Promise<Extraction<z.output<Schema>>> {
    const send = () => provider.extract({ role, schema, request: request(part) });
    const result = await send();
    if (result.ok) return result;
    switch (result.refusal) {
      case "invalid_answer":
      case "no_golden":
        return result;
      case "unavailable": {
        if (part.type !== "document" || part.mediaType !== "application/pdf") return result;
        const text = await textLayer(part.data);
        if (!text) return result;
        part = text;
        return send();
      }
      default: {
        const unknown: never = result.refusal;
        return unknown;
      }
    }
  };
}

function failure(reason: ExtractionRefusal | "invalid_original") {
  return { kind: "processing", reason } as const;
}

async function cascade(
  ask: ReturnType<typeof reader>,
  type: "receipt" | "invoice",
  exponents: Exponents,
) {
  const schema = answers[type];
  const first = await ask(schema, (part) => extractRequest(type, part));
  if (!first.ok) return failure(first.refusal);
  let answer = first.answer;
  const score = quality(answer, exponents);
  if (score < SMART_THRESHOLD) {
    const second = await ask(schema, (part) => smartRequest(type, part), "smart");
    if (!second.ok) return failure(second.refusal);
    answer = merge(answer, second.answer, exponents);
  }
  const retry = retryFields(answer, exponents);
  if (retry) {
    const third = await ask(retry.schema, retry.request, "smart");
    if (!third.ok) return failure(third.refusal);
    answer = merge(answer, third.answer, exponents);
  }
  return { kind: "extracted", score, ...checkFields(answer, exponents) } as const;
}

type Delivery = "worker" | { triggerChildrenAndWait?: JobChildWaiter };

async function persist(
  transact: WithServiceTransaction,
  { spaceId, inboxItemId }: Identity,
  result: Extract<Awaited<ReturnType<typeof cascade>>, { kind: "extracted" }>,
  delivery: Delivery,
) {
  const { fields, missing, reasons, repairs, flags, score } = result;
  const { type, lineItems, total, currency } = fields;
  const date = fields.type === "invoice" ? fields.invoiceDate : fields.date;
  const dueDate = fields.type === "invoice" ? fields.dueDate : null;
  const descriptor = fields.type === "invoice" ? fields.issuer : fields.merchant;
  const amount = total !== null && currency ? { amountMinor: total, currency } : null;
  const record = createRecordedTransaction({
    transact,
    correlationId: inboxItemId,
    ...(delivery === "worker" ? {} : delivery),
  });
  return record(async (db, recordEvents) => {
    const evidence = await merchantGuess(db, spaceId, descriptor ?? "");
    const guess = evidence.resolved ? evidence.canonicalName : null;
    const extracted = {
      ...fields,
      missing,
      reasons,
      repairs,
      flags,
      score,
      merchantEvidence: evidence,
    };
    const extractedHash = createHash("sha256").update(JSON.stringify(extracted)).digest("hex");
    const values = {
      type,
      extracted: { ...extracted, extractedHash },
      lineItems,
      amountMinor: amount?.amountMinor ?? null,
      currency: amount?.currency ?? null,
      date,
      dueDate,
      merchantGuess: guess,
      productNames: lineItems?.map((line) => line.name).join(" ") || null,
    };
    const saved = await saveExtraction(db, spaceId, inboxItemId, values);
    if (!saved) return { kind: "skipped" } as const;
    const events = [receiptEvent({ ...values, id: inboxItemId }, extractedHash)];
    if (delivery === "worker")
      await emit(db, receiptEnvelope(spaceId, inboxItemId), events, () => {});
    else recordEvents(spaceId, events);
    return result;
  });
}

export async function extractInboxDocument(
  transact: WithServiceTransaction,
  { spaceId, inboxItemId }: Identity,
  vault: Pick<Vault, "read">,
  provider: ExtractionProvider | null = inboxProvider(),
  delivery: Delivery = {},
) {
  const row = await transact((db) => getInboxItem(db, spaceId, inboxItemId));
  if (row?.status !== "processing") return { kind: "skipped" } as const;
  if (!provider) return failure("unavailable");
  const path = row.filePaths[0];
  if (!path) return failure("invalid_original");
  const original = await readOriginal(spaceId, path, vault);
  if (!original.ok) return failure(original.reason);
  const ask = reader(provider, original.part);
  const classification = await ask(classificationSchema, classifyRequest).catch(() => null);
  if (!classification) return failure("unavailable");
  if (!classification.ok) return failure(classification.refusal);
  const { type } = classification.answer;
  switch (type) {
    case "statement":
    case "other": {
      const [saved] = await transact((db) =>
        db
          .update(inboxItems)
          .set({ type, status: "archived" })
          .where(
            and(
              eq(inboxItems.spaceId, spaceId),
              eq(inboxItems.id, inboxItemId),
              eq(inboxItems.status, "processing"),
            ),
          )
          .returning({ id: inboxItems.id }),
      );
      return saved ? ({ kind: "archived", type } as const) : ({ kind: "skipped" } as const);
    }
    case "receipt":
    case "invoice": {
      const units = await transact((db) =>
        db.select({ code: currencies.code, exponent: currencies.exponent }).from(currencies),
      );
      const exponents = new Map(units.map((unit) => [unit.code, unit.exponent]));
      const result = await cascade(ask, type, exponents).catch(() => failure("unavailable"));
      if (result.kind === "processing") return result;
      return persist(transact, { spaceId, inboxItemId }, result, delivery);
    }
    default: {
      const unknown: never = type;
      return unknown;
    }
  }
}
