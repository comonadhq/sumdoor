import { z } from "zod";

import { doorError } from "../../api/errors";
import {
  DOCUMENT,
  DOCUMENT_PAGE,
  downloadDocument,
  getDocument,
  listDocuments,
} from "../../services/inbox/documents";
import { router, spaceProcedure } from "../init";

const read = { readOnlyHint: true, destructiveHint: false, idempotentHint: true };
const byId = z.strictObject({ id: z.guid() });

export const documentsRouter = router({
  list: spaceProcedure
    .meta({
      scope: "documents.read",
      rest: { method: "GET", path: "/documents", summary: "List documents" },
      mcp: {
        tool: "documents_list",
        title: "List documents",
        description: "List document details newest first. Pass next as after for the next page.",
        ...read,
      },
    })
    .input(DOCUMENT_PAGE)
    .output(z.object({ items: z.array(DOCUMENT), next: z.guid().nullable() }))
    .query(({ ctx, input }) => listDocuments(ctx.db, ctx.principal.spaceId, input)),
  get: spaceProcedure
    .meta({
      scope: "documents.read",
      rest: { method: "GET", path: "/documents/{id}", summary: "Read document details" },
      mcp: {
        tool: "documents_get",
        title: "Read document details",
        description: "Read one document by Inbox item ID.",
        ...read,
      },
    })
    .input(byId)
    .output(DOCUMENT)
    .query(async ({ ctx, input }) => {
      const document = await getDocument(ctx.db, ctx.principal.spaceId, input.id);
      if (!document) throw doorError({ code: "FORBIDDEN" });
      return document;
    }),
  download: spaceProcedure
    .meta({
      scope: "documents.read",
      rest: {
        method: "GET",
        path: "/documents/{id}/download",
        binary: true,
        summary: "Download the original document",
      },
      mcp: {
        tool: "documents_download",
        title: "Download a document",
        description: "Get a short-lived signed URL for the original document by Inbox item ID.",
        ...read,
      },
    })
    .input(byId)
    .output(z.object({ signedUrl: z.url() }))
    .query(async ({ ctx, input }) => {
      const result = await downloadDocument(ctx.db, ctx.principal.spaceId, input.id);
      if (!result) throw doorError({ code: "FORBIDDEN" });
      if ("unavailable" in result) throw doorError({ code: "SERVICE_UNAVAILABLE" });
      return result;
    }),
});
