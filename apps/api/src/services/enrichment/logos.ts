import type { spaceMerchantOverrides } from "@sumdoor/db/schema";
import type { MerchantAliasProvider } from "@sumdoor/db/vocabularies";
import { logoDomain } from "@sumdoor/merchants";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import type { approvedMerchantsByIds } from "../platform/read-contracts";
import { brandfetchClientId } from "./env";

type Merchant = Awaited<ReturnType<typeof approvedMerchantsByIds>>[number];
type Override = typeof spaceMerchantOverrides.$inferSelect;

export interface LogoRow {
  name: string;
  merchant: Pick<
    Merchant,
    "id" | "takedown" | "logoSource" | "logoPath" | "logoEtag" | "domain"
  > | null;
  override?: Pick<Override, "spaceId" | "merchantId" | "logoPath"> | null;
  provider?: MerchantAliasProvider;
  providerLogoUrl?: string | null;
}

interface Brandfetch {
  domain: string;
  brandfetchClientId: string;
}

export type ResolvedLogo = { name: string } & (
  | { kind: "monogram"; takenDown: boolean }
  | { kind: "private" | "admin" | "provider"; src: string }
  | ({ kind: "brandfetch" } & Brandfetch)
);

export function publicLogoPath(merchantId: string) {
  return `merchant-logos/${merchantId}.webp`;
}

export function privateLogoPath(spaceId: string, merchantId: string, version?: string) {
  return version
    ? `${spaceId}/merchant-logos/${merchantId}/${version}.webp`
    : `${spaceId}/${publicLogoPath(merchantId)}`;
}

function ownPath(spaceId: string, { merchant, override }: LogoRow) {
  if (
    !spaceId.trim() ||
    !merchant?.id.trim() ||
    merchant.takedown ||
    override?.spaceId !== spaceId ||
    override.merchantId !== merchant.id
  )
    return;
  const path = override.logoPath;
  if (!path) return;
  if (path === privateLogoPath(spaceId, merchant.id)) return path;
  const version = z.uuid({ version: "v4" }).safeParse(
    path
      .split("/")
      .at(-1)
      ?.replace(/\.webp$/, ""),
  );
  if (version.success && path === privateLogoPath(spaceId, merchant.id, version.data)) return path;
}

function plaidLogoUrl(value: string | null | undefined) {
  if (!value) return;
  try {
    const url = new URL(value.trim());
    if (url.protocol === "https:" && !url.username && !url.password) return url.href;
  } catch (error) {
    if (!(error instanceof TypeError)) throw error;
  }
}

// Source: B18, Logos, consent and governance. One hour for a page of Transactions.
const SIGNED_URL_SECONDS = 3600;

export async function resolveLogos(
  storage: SupabaseClient["storage"],
  spaceId: string,
  rows: readonly LogoRow[],
): Promise<ResolvedLogo[]> {
  const paths = rows.map((row) => ownPath(spaceId, row));
  const distinct = [...new Set(paths.filter((path) => path !== undefined))];
  const signed = new Map<string, string>();
  if (distinct.length) {
    const { data, error } = await storage
      .from("vault")
      .createSignedUrls(distinct, SIGNED_URL_SECONDS);
    if (!error) {
      for (const entry of data) {
        if (!entry.error && entry.path && entry.signedUrl) signed.set(entry.path, entry.signedUrl);
      }
    }
  }

  const clientId = brandfetchClientId();
  return rows.map(({ name, merchant, provider, providerLogoUrl }, index): ResolvedLogo => {
    if (merchant?.takedown) return { name, kind: "monogram", takenDown: true };
    const path = paths[index];
    const src = path && signed.get(path);
    if (src) return { name, kind: "private", src };
    if (
      merchant?.logoSource === "admin" &&
      merchant.logoEtag &&
      merchant.logoPath === publicLogoPath(merchant.id)
    ) {
      const { data } = storage.from("media").getPublicUrl(merchant.logoPath);
      return {
        name,
        kind: "admin",
        src: `${data.publicUrl}?v=${encodeURIComponent(merchant.logoEtag)}`,
      };
    }
    const providerSrc = provider === "plaid" && plaidLogoUrl(providerLogoUrl);
    if (providerSrc) return { name, kind: "provider", src: providerSrc };
    const domain = logoDomain(merchant?.domain);
    if (domain && clientId)
      return { name, kind: "brandfetch", domain, brandfetchClientId: clientId };
    return { name, kind: "monogram", takenDown: false };
  });
}
