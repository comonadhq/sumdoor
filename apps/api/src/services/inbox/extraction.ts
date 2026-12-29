import { getInboxItem } from "@sumdoor/db/queries/inbox";
import { currencies, inboxItems } from "@sumdoor/db/schema";
import {
  classificationSchema,
  classifyRequest,
  extractRequest,
  invoiceSchema,
  normalise,
  receiptSchema,
} from "@sumdoor/documents";
import type {
  AnswerSchema,
  Extraction,
  ExtractionPart,
  ExtractionProvider,
  ExtractionRefusal,
  ExtractionRequest,
} from "@sumdoor/llm";
import { and, eq } from "drizzle-orm";
import type { PDFDocumentLoadingTask } from "unpdf/pdfjs";
import { z } from "zod";

import type { WithServiceTransaction } from "../../trpc/init";
import { inboxProvider } from "./env";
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
  ): Promise<Extraction<z.output<Schema>>> {
    const send = () => provider.extract({ role: "fast", schema, request: request(part) });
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

export async function extractInboxDocument(
  transact: WithServiceTransaction,
  { spaceId, inboxItemId }: Identity,
  vault: Pick<Vault, "read">,
  provider: ExtractionProvider | null = inboxProvider(),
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
      const schema = type === "receipt" ? receiptSchema : invoiceSchema;
      const result = await ask(schema, (part) => extractRequest(type, part)).catch(() => null);
      if (!result) return failure("unavailable");
      if (!result.ok) return failure(result.refusal);
      const { currency } = result.answer;
      const [unit] =
        currency === null
          ? []
          : await transact((db) =>
              db
                .select({ exponent: currencies.exponent })
                .from(currencies)
                .where(eq(currencies.code, currency)),
            );
      return { kind: "extracted", ...normalise(result.answer, unit?.exponent) } as const;
    }
    default: {
      const unknown: never = type;
      return unknown;
    }
  }
}
