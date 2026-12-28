import type { Db } from "@sumdoor/db/queries/db";
import type { ImportBatchRow } from "@sumdoor/db/queries/import-batches";
import { csvBatch } from "@sumdoor/db/queries/imports";
import { z } from "zod";

import { doorError } from "../../api/errors";
import { FILE_BYTES, fileHash, type RANGE_INPUT } from "./import-contract";

const config = z.object({ SUPABASE_URL: z.url(), SUPABASE_SECRET_KEY: z.string().trim().min(1) });
const unavailable = () => doorError({ code: "SERVICE_UNAVAILABLE", reason: "storage_unavailable" });
const removed = () => doorError({ code: "CONFLICT", reason: "file_removed" });

export function importPath(spaceId: string, id: string) {
  return `${spaceId.toLowerCase()}/imports/${id.toLowerCase()}.csv`;
}

function pathOf(batch: ImportBatchRow | undefined) {
  if (!batch || batch.filePath !== importPath(batch.spaceId, batch.id)) throw removed();
  return batch.filePath;
}

async function request(
  path: string,
  method: string,
  body?: string | Uint8Array<ArrayBuffer>,
  range?: string,
) {
  const env = config.safeParse(process.env);
  if (!env.success) throw unavailable();
  const headers = new Headers({ apikey: env.data.SUPABASE_SECRET_KEY });
  if (method === "GET") headers.set("Accept-Encoding", "identity");
  if (range) headers.set("Range", range);
  if (method === "POST") headers.set("Content-Type", "text/csv");
  if (method === "DELETE") headers.set("Content-Type", "application/json");
  try {
    return await fetch(new URL(`/storage/v1/object/vault${path}`, env.data.SUPABASE_URL), {
      method,
      redirect: "error",
      headers,
      body,
      signal: AbortSignal.timeout(60_000),
    });
  } catch {
    throw unavailable();
  }
}

export async function uploadImport(path: string, bytes: Buffer) {
  const res = await request("/" + path, "POST", new Uint8Array(bytes));
  await res.body?.cancel();
  if (!res.ok) throw unavailable();
}

export async function removeImports(paths: readonly string[]) {
  if (!paths.length) return;
  const res = await request("", "DELETE", JSON.stringify({ prefixes: paths }));
  await res.body?.cancel();
  if (!res.ok) throw unavailable();
}

async function download(path: string, offset: number, length: number) {
  const res = await request("/" + path, "GET", undefined, `bytes=${offset}-${offset + length - 1}`);
  if (!res.ok) {
    await res.body?.cancel();
    if ([400, 404, 416].includes(res.status)) throw removed();
    throw unavailable();
  }
  const range = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(res.headers.get("content-range") ?? "");
  const total = Number(range?.[3] ?? res.headers.get("content-length"));
  const size = Number(res.headers.get("content-length"));
  if (
    !size ||
    size > length ||
    total > FILE_BYTES ||
    (range ? Number(range[1]) !== offset || Number(range[2]) + 1 !== offset + size : offset !== 0)
  ) {
    await res.body?.cancel();
    throw unavailable();
  }
  const bytes = Buffer.from(await res.arrayBuffer());
  if (bytes.length !== size) throw unavailable();
  return { bytes, nextOffset: offset + size < total ? offset + size : null };
}

export async function downloadImport(batch: ImportBatchRow) {
  const { bytes } = await download(pathOf(batch), 0, FILE_BYTES);
  if (fileHash(bytes) !== batch.fileSha256) throw unavailable();
  return bytes;
}

export async function readFile(db: Db, { batchId, offset, length }: z.output<typeof RANGE_INPUT>) {
  const { bytes, nextOffset } = await download(pathOf(await csvBatch(db, batchId)), offset, length);
  return { file: bytes.toString("base64"), nextOffset };
}
