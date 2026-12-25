import type {} from "use-intl/core";

import type { Messages } from "./namespaces";

declare module "use-intl/core" {
  interface AppConfig {
    Messages: Messages;
  }
}

export { CLDR_PLURAL_CATEGORIES, type CldrPluralSpec, type PluralCategory } from "./cldr";
export {
  LOCALES_MANIFEST,
  type LocaleItem,
  type LocaleStatus,
  type LocalesManifest,
  RELEASED_LOCALES,
  SOURCE_LOCALE,
} from "./locales";
export {
  CLIENT_NAMESPACES,
  type ClientNamespace,
  deepMergeUnique,
  enGB,
  LANE_KEYS,
  type LaneKey,
  type MessageKey,
  type Messages,
  type MessageTree,
  type Namespace,
  READ_REASON_MESSAGE_KEYS,
  SPLIT_NAMESPACES,
  type SplitNamespace,
  STATUS_MESSAGE_KEYS,
  type StatusWord,
  TRANSACTION_STATUS_MESSAGE_KEYS,
  TRANSACTION_STATUSES,
  type TransactionStatus,
  selectClientMessages,
} from "./namespaces";
export {
  createServerTranslator,
  type MissingMessageReport,
  type MissingMessageReporter,
  messageStrictness,
  pageMessageHandlers,
} from "./runtime";
