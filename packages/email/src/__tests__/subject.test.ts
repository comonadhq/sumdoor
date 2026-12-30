import { expect, test } from "bun:test";

import { renderNoticeEmail } from "../NoticeEmail";
import { fixture } from "./fixture";

for (const type of [
  "bill_due",
  "invoice_due",
  "series_amount_changed",
  "series_account_changed",
  "series_missed",
  "export_completed",
  "api_key_created",
  "inbox_address_rotated",
  "oauth_client_authorised",
  "base_currency_recomputed",
]) {
  test(`[control:B16B-MINIMAL] ${type} never interpolates private fields`, async () => {
    const input = fixture(type);
    const mail = await renderNoticeEmail(input);
    for (const value of Object.values(mail)) {
      expect(value).not.toMatch(/£381|Synthetic Shop|Example Name|97%|synthetic_key/);
    }
    expect(mail.subject + mail.preview).not.toContain(input.notices[0]?.jobId ?? "");
    if (type === "export_completed") {
      expect(mail.text).toContain(`/transactions?sheet=export&id=${input.notices[0]?.jobId}`);
      expect(mail.text).toContain("/settings/notifications");
      expect(mail.text).toContain("unsubscribe");
    }
    if (type === "inbox_address_rotated") {
      expect(mail.text).toContain("/inbox");
      expect(mail.text).not.toContain("unsubscribe");
      expect(JSON.stringify(mail)).not.toMatch(/@inbox\.sumdoor\.com|[a-f0-9]{64}/i);
    }
    if (type === "api_key_created" || type === "oauth_client_authorised")
      expect(mail.text).not.toContain("unsubscribe");
  });
}
