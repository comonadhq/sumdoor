"use client";

import {
  type ClientNamespace,
  type Messages,
  type MissingMessageReporter,
  pageMessageHandlers,
} from "@sumdoor/i18n";
import { UiLabelsProvider } from "@sumdoor/ui/labels";
import { NextIntlClientProvider } from "next-intl";
import { usePathname } from "next/navigation";
import { type ReactNode, useMemo } from "react";

export type ClientMessages = Pick<Messages, ClientNamespace>;

function defaultClientReport(report: {
  readonly code: string;
  readonly key: string;
  readonly namespace?: string;
  readonly locale?: string;
  readonly route?: string;
}) {
  console.error(
    JSON.stringify({
      level: "error",
      event: "i18n_missing_message_client",
      ...report,
    }),
  );
}

export function I18nClientProvider({
  locale,
  messages,
  strict,
  route,
  report = defaultClientReport,
  children,
}: {
  readonly locale: string;
  readonly messages: ClientMessages;
  readonly strict: boolean;
  readonly route?: string;
  readonly report?: MissingMessageReporter;
  readonly children: ReactNode;
}) {
  const pathname = usePathname();
  const resolvedRoute = route ?? pathname ?? undefined;

  const handlers = useMemo(
    () =>
      pageMessageHandlers({
        strict,
        locale,
        route: resolvedRoute,
        report,
      }),
    [locale, report, resolvedRoute, strict],
  );

  const uiLabels = useMemo(
    () => ({
      close: messages.ui.close,
      commandTitle: messages.ui.commandTitle,
      commandDescription: messages.ui.commandDescription,
    }),
    [messages.ui.close, messages.ui.commandDescription, messages.ui.commandTitle],
  );

  return (
    <NextIntlClientProvider
      locale={locale}
      messages={messages}
      timeZone="Etc/UTC"
      onError={handlers.onError}
      getMessageFallback={handlers.getMessageFallback}
    >
      <UiLabelsProvider labels={uiLabels}>{children}</UiLabelsProvider>
    </NextIntlClientProvider>
  );
}
