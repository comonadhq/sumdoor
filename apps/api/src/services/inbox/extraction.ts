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
import type { z } from "zod";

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

async function readOriginal(spaceId: string, path: string, vault: Pick<Vault, "read">) {
  const prefix = spaceId.toLowerCase() + "/inbox/";
  if (!path.startsWith(prefix)) return null;
  const ext = /^[a-f0-9]{64}\.([a-z]+)$/.exec(path.slice(prefix.length))?.[1];
  if (!ext) return null;
  const mediaType = mediaTypes.get(ext);
  if (!mediaType) return null;
  const bytes = await vault.read(path);
  if (!bytes?.length || originalPath(spaceId, { bytes, mediaType, ext }) !== path) return null;
  if (mediaType === "text/plain") {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes).trim();
    return text ? ({ type: "text", text } as const) : null;
  }
  return { type: "document", mediaType, data: bytes.toString("base64") } as const;
}

async function textLayer(data: string): Promise<ExtractionPart | null> {
  const { getDocumentProxy, extractText } = await import("unpdf");
  const pdf = await getDocumentProxy(new Uint8Array(Buffer.from(data, "base64")), {
    verbosity: 0,
    useWorkerFetch: false,
  });
  try {
    const { text } = await extractText(pdf, { mergePages: true });
    return text.trim() ? { type: "text", text: text.trim() } : null;
  } finally {
    await pdf.loadingTask.destroy();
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
  const original = await readOriginal(spaceId, path, vault).catch(() => null);
  if (!original) return failure("invalid_original");
  const ask = reader(provider, original);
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
