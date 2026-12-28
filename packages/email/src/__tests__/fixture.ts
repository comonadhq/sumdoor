import type { NoticeEmailInput } from "../NoticeEmail";

export function fixture(type = "export_completed"): NoticeEmailInput {
  const notice = {
    type,
    jobId: crypto.randomUUID(),
    amount: "£381.12",
    merchant: "Synthetic Shop",
    name: "Example Name",
    balance: "97%",
    key: "synthetic_key",
  };
  return {
    appUrl: "http://localhost:3541",
    firstAttemptAt: "2026-10-31T09:00:00Z",
    detail: "minimal",
    notices: [notice],
  };
}
