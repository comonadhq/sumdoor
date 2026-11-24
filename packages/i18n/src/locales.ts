import manifest from "../locales.json";

export type LocaleStatus = "draft" | "in_review" | "released" | "pseudo";

export interface LocaleItem {
  readonly tag: string;
  readonly parent?: string;
  readonly status: LocaleStatus;
  readonly review_ref?: string;
}

export interface LocalesManifest {
  readonly source: string;
  readonly locales: readonly LocaleItem[];
}

export const LOCALES_MANIFEST: LocalesManifest = {
  source: manifest.source,
  locales: manifest.locales.map((item) => ({
    tag: item.tag,
    status: item.status === "released" ? "released" : "draft",
  })),
};

export const SOURCE_LOCALE: string = manifest.source;

export const RELEASED_LOCALES: readonly string[] = LOCALES_MANIFEST.locales
  .filter((item) => item.status === "released")
  .map((item) => item.tag);
