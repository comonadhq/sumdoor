import { z } from "zod";

const LOCALE_STATUS = z.enum(["draft", "in_review", "released", "pseudo"]);

const LOCALE_ITEM = z.strictObject({
  tag: z.string().min(1),
  parent: z.string().min(1).optional(),
  status: LOCALE_STATUS,
  review_ref: z.string().min(1).optional(),
});

function isCanonicalBcp47(tag: string): boolean {
  try {
    const canonical = Intl.getCanonicalLocales(tag);
    return canonical.length === 1 && canonical[0] === tag;
  } catch {
    return false;
  }
}

function languageSubtag(tag: string): string {
  return tag.split("-")[0]?.toLowerCase() ?? "";
}

// Source: ADR 0023 D5 manifest invariants.
export const LOCALES_MANIFEST_SCHEMA = z
  .strictObject({
    source: z.string().min(1),
    locales: z.array(LOCALE_ITEM).min(1),
  })
  .superRefine((manifest, ctx) => {
    const byTag = new Map<string, z.output<typeof LOCALE_ITEM>>();
    for (const [index, item] of manifest.locales.entries()) {
      if (!isCanonicalBcp47(item.tag)) {
        ctx.addIssue({
          code: "custom",
          path: ["locales", index, "tag"],
          message: `tag "${item.tag}" is not a canonical BCP 47 tag`,
        });
      }
      if (byTag.has(item.tag)) {
        ctx.addIssue({
          code: "custom",
          path: ["locales", index, "tag"],
          message: `duplicate locale tag "${item.tag}"`,
        });
      }
      byTag.set(item.tag, item);
    }

    const sourceItem = byTag.get(manifest.source);
    if (sourceItem === undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["source"],
        message: `source "${manifest.source}" does not name a listed locale`,
      });
    } else if (sourceItem.status !== "released") {
      ctx.addIssue({
        code: "custom",
        path: ["source"],
        message: `source "${manifest.source}" must have status "released"`,
      });
    }

    for (const [index, item] of manifest.locales.entries()) {
      if (item.parent !== undefined) {
        const parentItem = byTag.get(item.parent);
        if (parentItem === undefined) {
          ctx.addIssue({
            code: "custom",
            path: ["locales", index, "parent"],
            message: `parent "${item.parent}" does not exist`,
          });
        } else {
          if (languageSubtag(item.tag) !== languageSubtag(parentItem.tag)) {
            ctx.addIssue({
              code: "custom",
              path: ["locales", index, "parent"],
              message: `parent "${item.parent}" must share language subtag with "${item.tag}"`,
            });
          }
          if (item.status === "released" && parentItem.status !== "released") {
            ctx.addIssue({
              code: "custom",
              path: ["locales", index, "parent"],
              message: `released overlay "${item.tag}" requires released parent "${item.parent}"`,
            });
          }
        }
      }
      if (item.status === "released" && item.tag !== manifest.source && !item.review_ref) {
        ctx.addIssue({
          code: "custom",
          path: ["locales", index, "review_ref"],
          message: `released locale "${item.tag}" requires review_ref`,
        });
      }
    }
  });

export type ValidatedLocalesManifest = z.output<typeof LOCALES_MANIFEST_SCHEMA>;
