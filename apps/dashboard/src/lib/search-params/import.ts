import { createParser, parseAsStringLiteral } from "nuqs/server";
import { z } from "zod";

import { createdAccountParser } from "./accounts";

export const importSteps = ["file", "mapping", "targets", "preview"] as const;
const origin = "https://app.sumdoor.invalid";

export function importNext(raw: string) {
  if (!raw.startsWith("/") || raw.startsWith("//") || raw.startsWith("/\\")) return null;
  const url = URL.parse(raw, origin);
  if (!url || url.origin !== origin || url.pathname.startsWith("//")) return null;
  return url.pathname + url.search + url.hash;
}

const batchIds = z.array(z.guid()).min(1);
export const previewTabParser = createParser({
  parse: (raw) => z.guid().safeParse(raw).data ?? null,
  serialize: String,
});
export const importParams = {
  view: previewTabParser,
  createdAccount: createdAccountParser,
  step: parseAsStringLiteral(importSteps).withDefault("file"),
  mapping: createParser({
    parse: (raw) => z.uuid().safeParse(raw).data ?? null,
    serialize: String,
  }),
  batch: createParser({
    parse: (raw) => {
      const ids = batchIds.safeParse(raw.split(","));
      return ids.success ? [...new Set(ids.data)] : null;
    },
    serialize: (ids) => ids.join(","),
  }),
  next: createParser({ parse: importNext, serialize: String }),
};
