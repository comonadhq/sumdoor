import { enGB, messageStrictness, pageMessageHandlers, SOURCE_LOCALE } from "@sumdoor/i18n";
import { getRequestConfig } from "next-intl/server";

function reportServerMissingMessage(report: {
  readonly code: string;
  readonly key: string;
  readonly namespace?: string;
  readonly locale?: string;
}) {
  console.error(
    JSON.stringify({
      level: "error",
      event: "i18n_missing_message",
      ...report,
    }),
  );
}

export default getRequestConfig(async ({ requestLocale }) => {
  const requested = await requestLocale;
  const locale = requested === SOURCE_LOCALE ? requested : SOURCE_LOCALE;
  const strict = messageStrictness({ VERCEL_ENV: process.env.VERCEL_ENV });
  const handlers = pageMessageHandlers({
    strict,
    locale,
    report: reportServerMissingMessage,
  });

  return {
    locale,
    messages: enGB,
    timeZone: "Etc/UTC",
    onError: handlers.onError,
    getMessageFallback: handlers.getMessageFallback,
  };
});
