import type { Db } from "@sumdoor/db/queries/db";
import { getInboxItem, listInbox } from "@sumdoor/db/queries/inbox";
import { INBOX_STATUSES, INBOX_TYPES } from "@sumdoor/db/vocabularies";
import { createClient } from "@supabase/supabase-js";
import { z } from "zod";

import { documentFilesOwned } from "./read-contracts";

const storageConfig = z.object({
  SUPABASE_URL: z.url(),
  SUPABASE_SECRET_KEY: z.string().trim().min(1),
});

export const DOCUMENT = z.object({
  id: z.guid(),
  type: z.enum(INBOX_TYPES).nullable(),
  status: z.enum(INBOX_STATUSES),
  receivedAt: z.string(),
  date: z.string().nullable(),
  dueDate: z.string().nullable(),
  amountMinor: z.int().nullable(),
  currency: z.string().nullable(),
  merchantGuess: z.string().nullable(),
});

export const DOCUMENT_PAGE = z.strictObject({
  after: z.guid().optional(),
  limit: z.int().min(1).max(200).default(50),
});

export async function listDocuments(
  db: Db,
  spaceId: string,
  query: z.output<typeof DOCUMENT_PAGE>,
) {
  const { items, next } = await listInbox(db, spaceId, query);
  return { items: items.map((row) => DOCUMENT.parse(row)), next };
}

export async function getDocument(db: Db, spaceId: string, id: string) {
  const row = await getInboxItem(db, spaceId, id);
  return row && DOCUMENT.parse(row);
}

const vaultFetch = Object.assign(
  (...[input, init]: Parameters<typeof fetch>) => {
    const timeout = AbortSignal.timeout(60_000);
    return fetch(input, {
      ...init,
      redirect: "error",
      signal: init?.signal ? AbortSignal.any([init.signal, timeout]) : timeout,
    });
  },
  { preconnect: fetch.preconnect },
);

function vault() {
  const config = storageConfig.parse(process.env);
  return createClient(config.SUPABASE_URL, config.SUPABASE_SECRET_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: vaultFetch },
  }).storage.from("vault");
}

// Source: DS-377. A signed read lasts five minutes.
const SIGNED_READ_SECONDS = 300;

export async function downloadDocument(db: Db, spaceId: string, id: string) {
  const row = await getInboxItem(db, spaceId, id);
  const path = row?.filePaths[0];
  if (!path || !row || !(await documentFilesOwned(db, spaceId, row))) return null;
  try {
    const { data, error } = await vault().createSignedUrl(path, SIGNED_READ_SECONDS);
    return error ? { unavailable: true } : { signedUrl: data.signedUrl };
  } catch {
    return { unavailable: true };
  }
}

export async function removeDocumentFiles(paths: readonly string[]) {
  const storage = vault();
  for (const path of paths) {
    const { error } = await storage.remove([path]);
    if (error) throw new Error("Vault removal failed");
  }
}

export async function eraseSpaceDocuments(spaceId: string) {
  const storage = vault();
  const folders = [z.guid().parse(spaceId).toLowerCase()];
  while (folders.length) {
    const folder = folders.pop();
    if (!folder) throw new Error("Missing Vault prefix");
    const { data, error } = await storage.list(folder);
    if (error) throw new Error("Vault listing failed");
    if (!data.length) continue;
    // Drain the first page before listing again so deletion cannot shift an unseen page past us.
    folders.push(folder);
    const paths: string[] = [];
    for (const file of data) {
      if (!file.name || file.name.includes("/") || file.name === "." || file.name === "..")
        throw new Error("Invalid Vault path");
      const path = folder + "/" + file.name;
      if (file.id === null) folders.push(path);
      else paths.push(path);
    }
    if (paths.length) {
      const removed = await storage.remove(paths);
      if (removed.error || !removed.data.length) throw new Error("Vault removal failed");
    }
  }
}
