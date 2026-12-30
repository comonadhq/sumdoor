import { createTranslator } from "use-intl/core";

import docs from "../messages/en-GB/docs.json" with { type: "json" };
import { SOURCE_LOCALE } from "./locales";

export const translateDocs = createTranslator({
  locale: SOURCE_LOCALE,
  messages: { docs },
  onError(error) {
    throw error;
  },
});
