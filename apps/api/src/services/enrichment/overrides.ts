import type { Db } from "@sumdoor/db/queries/db";
import { spaceMerchantOverrides } from "@sumdoor/db/schema";
import { LOGO_BASE64_MAX, LOGO_UPLOAD_MAX_BYTES, validDisplayName } from "@sumdoor/merchants";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";

import { doorError } from "../../api/errors";
import type { OnAfterCommit } from "../../trpc/init";
import type { DomainEvent } from "../emission";
import { approvedMerchantsByIds } from "../platform/read-contracts";
import { lockMerchantChanges } from "./aliases";
import { processLogoUpload } from "./logo-upload";
import { privateLogoPath } from "./logos";
import { getMerchant } from "./merchants";
import { MERCHANT_STORAGE, merchantStorage } from "./read-contracts";

export const OVERRIDE = z
  .strictObject({
    merchantId: z.guid(),
    displayName: z.string().refine(validDisplayName).trim().min(1).max(80).optional(),
    uploadPath: z.string().optional(),
    file: z.string().max(LOGO_BASE64_MAX).meta({ contentEncoding: "base64" }).optional(),
  })
  .meta({
    oneOf: [
      { required: ["file"] },
      { required: ["uploadPath"] },
      {
        required: ["displayName"],
        not: { anyOf: [{ required: ["file"] }, { required: ["uploadPath"] }] },
      },
    ],
  })
  .refine(
    ({ displayName, file, uploadPath }) =>
      file === undefined
        ? uploadPath !== undefined || displayName !== undefined
        : uploadPath === undefined,
    { error: "Provide a name or exactly one logo source" },
  );

function invalid(): never {
  throw doorError({ code: "BAD_REQUEST", reason: "invalid_logo" });
}
function unavailable(): never {
  throw doorError({ code: "SERVICE_UNAVAILABLE", reason: "logo_storage" });
}

function decode(file: string) {
  const padding = file.endsWith("==") ? 2 : file.endsWith("=") ? 1 : 0;
  if (
    !file.length ||
    file.length % 4 !== 0 ||
    (file.length / 4) * 3 - padding > LOGO_UPLOAD_MAX_BYTES
  )
    invalid();
  const bytes = Buffer.from(file, "base64");
  if (bytes.toString("base64") !== file) invalid();
  return bytes;
}

type Vault = ReturnType<ReturnType<typeof merchantStorage>["from"]>;

async function remove(vault: Vault, path: string) {
  const { error } = await vault.remove([path]);
  if (error) unavailable();
}
async function upload(vault: Vault, path: string, bytes: Buffer) {
  const { error } = await vault.upload(path, bytes, {
    contentType: "image/webp",
    upsert: false,
    cacheControl: "0",
  });
  if (error) unavailable();
}
async function readUpload(path: string) {
  const { SUPABASE_URL, SUPABASE_SECRET_KEY } = MERCHANT_STORAGE.parse(process.env);
  const response = await fetch(new URL(`/storage/v1/object/vault/${path}`, SUPABASE_URL), {
    headers: { apikey: SUPABASE_SECRET_KEY, "Accept-Encoding": "identity" },
    redirect: "error",
    signal: AbortSignal.timeout(60000),
  });
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    if (response.status === 400 || response.status === 404) return null;
    throw new Error("Vault read failed");
  }
  const reader = response.body.getReader();
  if (Number(response.headers.get("content-length")) > LOGO_UPLOAD_MAX_BYTES) {
    await reader.cancel();
    return null;
  }
  const bytes = Buffer.alloc(LOGO_UPLOAD_MAX_BYTES);
  let size = 0;
  for (;;) {
    const part = await reader.read();
    if (part.done) return bytes.subarray(0, size);
    if (size + part.value.byteLength > LOGO_UPLOAD_MAX_BYTES) {
      await reader.cancel();
      return null;
    }
    bytes.set(part.value, size);
    size += part.value.byteLength;
  }
}

function ownsUpload(spaceId: string, path: string) {
  const prefix = `${spaceId}/uploads/`;
  return path.startsWith(prefix) && z.uuid().safeParse(path.slice(prefix.length)).success;
}

export async function discardUpload(spaceId: string, path: string) {
  if (ownsUpload(spaceId, path)) await remove(merchantStorage().from("vault"), path);
}

async function temporary(vault: Vault, spaceId: string, path: string) {
  if (!ownsUpload(spaceId, path)) invalid();
  const bytes = await readUpload(path).catch(unavailable);
  await remove(vault, path);
  if (!bytes) invalid();
  return bytes;
}

export async function prepareLogo(
  spaceId: string,
  file: string | undefined,
  uploadPath: string | undefined,
) {
  const bytes =
    file !== undefined
      ? decode(file)
      : uploadPath !== undefined
        ? await temporary(merchantStorage().from("vault"), spaceId, uploadPath)
        : undefined;
  const logo = bytes && (await processLogoUpload(bytes));
  if (logo === null) invalid();
  return logo;
}

export async function overrideMerchant(
  db: Db,
  spaceId: string,
  { merchantId, displayName, file, uploadPath }: z.output<typeof OVERRIDE>,
  { onRollback, onAfterCommit }: { onRollback: OnAfterCommit; onAfterCommit: OnAfterCommit },
) {
  const vault = merchantStorage().from("vault");
  const logo = await prepareLogo(spaceId, file, uploadPath);
  await lockMerchantChanges(db, spaceId);
  if (!(await approvedMerchantsByIds(db, [merchantId])).length)
    throw doorError({ code: "NOT_FOUND" });
  const [prev] = await db
    .select()
    .from(spaceMerchantOverrides)
    .where(
      and(
        eq(spaceMerchantOverrides.spaceId, spaceId),
        eq(spaceMerchantOverrides.merchantId, merchantId),
      ),
    )
    .for("update");
  const path = logo ? privateLogoPath(spaceId, merchantId, crypto.randomUUID()) : undefined;
  if (logo && path) {
    await upload(vault, path, logo.bytes);
    onRollback(() => remove(vault, path));
    const previous = prev?.logoPath;
    if (previous && previous !== path)
      onAfterCommit(async () => {
        try {
          await remove(vault, previous);
        } catch {
          console.error(
            JSON.stringify({
              level: "error",
              event: "merchant_logo_cleanup_failed",
              spaceId,
              merchantId,
            }),
          );
        }
      });
  }
  const changes = { ...(displayName ? { displayName } : {}), ...(path ? { logoPath: path } : {}) };
  await db
    .insert(spaceMerchantOverrides)
    .values({ spaceId, merchantId, ...changes })
    .onConflictDoUpdate({
      target: [spaceMerchantOverrides.spaceId, spaceMerchantOverrides.merchantId],
      set: { ...changes, updatedAt: sql`now()` },
    });
  const event: DomainEvent = {
    event: "merchant.assigned",
    keyParts: [merchantId],
    payload: { merchantId, fields: Object.keys(changes) },
    undo: null,
  };
  return { result: await getMerchant(db, spaceId, merchantId), event };
}
