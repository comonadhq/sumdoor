import type { spaceMerchantOverrides } from "@sumdoor/db/schema";
import type { MerchantAliasProvider } from "@sumdoor/db/vocabularies";
import type { SupabaseClient } from "@supabase/supabase-js";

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
  | ({ kind: "private" | "admin" | "provider"; src: string } & Partial<Brandfetch>)
  | ({ kind: "brandfetch" } & Brandfetch)
);

export function publicLogoPath(merchantId: string) {
  return `merchant-logos/${merchantId}.webp`;
}

export function privateLogoPath(spaceId: string, merchantId: string) {
  return `${spaceId}/${publicLogoPath(merchantId)}`;
}

function ownPath(spaceId: string, { merchant, override }: LogoRow) {
  if (
    !merchant ||
    merchant.takedown ||
    override?.spaceId !== spaceId ||
    override.merchantId !== merchant.id
  )
    return;
  const path = privateLogoPath(spaceId, merchant.id);
  return override.logoPath === path ? path : undefined;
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
    const domain = merchant?.domain?.trim();
    const fallback = domain && clientId ? { domain, brandfetchClientId: clientId } : undefined;
    const path = paths[index];
    const src = path && signed.get(path);
    if (src) return { name, kind: "private", src, ...fallback };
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
        ...fallback,
      };
    }
    if (provider === "plaid" && providerLogoUrl?.trim())
      return { name, kind: "provider", src: providerLogoUrl, ...fallback };
    if (fallback) return { name, kind: "brandfetch", ...fallback };
    return { name, kind: "monogram", takenDown: false };
  });
}
