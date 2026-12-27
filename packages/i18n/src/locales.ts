import manifest from "../locales.json" with { type: "json" };
import { LOCALES_MANIFEST_SCHEMA } from "./manifest-schema";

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

export const LOCALES_MANIFEST: LocalesManifest = LOCALES_MANIFEST_SCHEMA.parse(manifest);

export const SOURCE_LOCALE: string = LOCALES_MANIFEST.source;

export const RELEASED_LOCALES: readonly string[] = LOCALES_MANIFEST.locales
  .filter((item) => item.status === "released")
  .map((item) => item.tag);
