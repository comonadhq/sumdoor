import { createTranslator, type IntlError, IntlErrorCode } from "use-intl/core";

import { enGB, type Messages, type Namespace } from "./namespaces";

export interface MissingMessageReport {
  readonly code: string;
  readonly key: string;
  readonly namespace?: string;
  readonly locale?: string;
  readonly route?: string;
}

export type MissingMessageReporter = (report: MissingMessageReport) => void;

// Source: B06 Missing messages contract (ADR 0023 D1).
// Non-strict ONLY in Vercel production; NODE_ENV=production alone never relaxes strictness.
export function messageStrictness(env: { readonly VERCEL_ENV?: string }): boolean {
  return env.VERCEL_ENV !== "production";
}

export function pageMessageHandlers(options: {
  readonly strict: boolean;
  readonly report: MissingMessageReporter;
  readonly locale?: string;
  readonly route?: string;
}): {
  readonly onError: (error: IntlError) => void;
  readonly getMessageFallback: (info: {
    readonly key: string;
    readonly namespace?: string;
    readonly error: IntlError;
  }) => string;
} {
  return {
    onError(error) {
      if (options.strict) {
        throw error;
      }
      if (error.code === IntlErrorCode.MISSING_MESSAGE) {
        return;
      }
      options.report({
        code: error.code,
        key: error.message,
        locale: options.locale,
        route: options.route,
      });
    },
    getMessageFallback({ key, namespace, error }) {
      if (options.strict) {
        throw error;
      }
      options.report({
        code: error.code,
        key: namespace ? `${namespace}.${key}` : key,
        namespace,
        locale: options.locale,
        route: options.route,
      });
      return "";
    },
  };
}

// Source: ADR 0023 D1 (server renders always throw on missing or unparsable keys).
export function createServerTranslator<N extends Namespace = never>(options: {
  readonly locale: string;
  readonly namespace?: N;
  readonly messages?: Messages;
}) {
  return createTranslator<Messages, N>({
    locale: options.locale,
    namespace: options.namespace,
    messages: options.messages ?? enGB,
    onError(error) {
      throw error;
    },
    getMessageFallback({ error }) {
      throw error;
    },
  });
}
