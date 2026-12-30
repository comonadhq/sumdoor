import { render, toPlainText } from "@react-email/render";
import { createServerTranslator, type Messages, SOURCE_LOCALE } from "@sumdoor/i18n";
import { requireDefinition } from "@sumdoor/notifications/registry";

import { Layout } from "./components/layout";

type Notice = {
  readonly type: string;
  readonly jobId?: string;
};
export type NoticeEmailInput = {
  readonly appUrl: string;
  readonly notices: readonly Notice[];
  readonly firstAttemptAt: string;
  readonly detail: "minimal" | "full";
};

function actionPath({ type, jobId }: Notice) {
  switch (type) {
    case "bill_due":
    case "invoice_due":
      return "/calendar";
    case "series_missed":
    case "series_amount_changed":
    case "series_account_changed":
      return "/recurring";
    case "export_completed":
      if (!jobId) throw new Error("Missing export id");
      return `/transactions?sheet=export&id=${encodeURIComponent(jobId)}`;
    case "inbox_address_rotated":
      return "/inbox";
    case "api_key_created":
    case "oauth_client_authorised":
      return "/settings/developer";
    case "base_currency_recomputed":
      return "/accounts";
    default:
      throw new Error("Unsupported email type");
  }
}

export async function renderNoticeEmail(input: NoticeEmailInput, messages?: Messages) {
  const leader = input.notices[0];
  if (!leader) throw new Error("Empty email group");
  const { copyKey, class: kind } = requireDefinition(leader.type);
  if (!copyKey.subject || !copyKey.preview) throw new Error("Missing email copy");
  const t = createServerTranslator({ locale: SOURCE_LOCALE, messages });
  const params = { count: input.notices.length, date: new Date(input.firstAttemptAt) };
  const subject = t(copyKey.subject, params);
  const preview = t(copyKey.preview, params);
  const manage = new URL("/settings/notifications", input.appUrl).href;
  const html = await render(
    <Layout preview={preview}>
      <h1>{t("notifications.email.heading")}</h1>
      {input.notices.map((notice, index) => {
        const row = requireDefinition(notice.type);
        if (row.class !== kind) throw new Error("Mixed email classes");
        const url = new URL(actionPath(notice), input.appUrl).href;
        return (
          <section key={`${notice.type}:${notice.jobId ?? index}`}>
            <h2>{t(row.copyKey.title, params)}</h2>
            <p>{t(row.copyKey.body, params)}</p>
            <p>
              <a href={url}>{t(row.copyKey.action)}</a>
            </p>
          </section>
        );
      })}
      {kind === "service" ? (
        <footer>
          <p>{t("notifications.email.unsubscribe")}</p>
          <a href={manage}>{t("notifications.email.manage")}</a>
        </footer>
      ) : (
        <p>{t("notifications.email.security")}</p>
      )}
    </Layout>,
  );
  return { subject, preview, html, text: toPlainText(html) };
}
