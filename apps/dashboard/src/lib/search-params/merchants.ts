import { createParser } from "nuqs/server";
import { z } from "zod";

export const MERCHANT_PARAMS = {
  merchant: createParser({
    parse: (raw) => z.guid().safeParse(raw).data ?? null,
    serialize: String,
  }),
};
