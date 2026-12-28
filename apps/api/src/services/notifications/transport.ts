import { type NoticeEmailInput, renderNoticeEmail } from "@sumdoor/email";
import { SMTPClient } from "emailjs";
import { z } from "zod";

import { canUnsubscribe, signSubscription } from "./unsubscribe";

export type EmailConfig = Readonly<{
  SUMDOOR_APP_URL?: string;
  SUMDOOR_API_URL?: string;
  SUMDOOR_EMAIL_LINK_SECRET?: string;
  RESEND_API_KEY?: string;
  SMTP_URL?: string;
}>;

export function emailConfig(env: EmailConfig | NodeJS.ProcessEnv): EmailConfig {
  const { SUMDOOR_APP_URL, SUMDOOR_API_URL, SUMDOOR_EMAIL_LINK_SECRET, RESEND_API_KEY, SMTP_URL } =
    env;
  return { SUMDOOR_APP_URL, SUMDOOR_API_URL, SUMDOOR_EMAIL_LINK_SECRET, RESEND_API_KEY, SMTP_URL };
}

type Envelope = Omit<NoticeEmailInput, "appUrl"> & {
  deliveryId: string;
  spaceId: string;
  to: string;
  linkKeyVersion?: number | null;
};
export type Outcome =
  | { status: "sent"; providerMessageId: string }
  | { status: "failed"; reason: "idempotency_conflict" | "provider_4xx" | "provider_5xx" | "stale" }
  | { status: "pending"; reason: "provider_5xx" }
  | { status: "skipped"; reason: "resolved" | "setting_off" | "paused" | "suppressed" | "cap" };

export function stale(firstAttemptAt: string, now: number) {
  return now - Date.parse(firstAttemptAt) >= 23 * 60 * 60 * 1000;
}

const sender = "Sumdoor <notifications@mail.sumdoor.com>";
const retry = { status: "pending", reason: "provider_5xx" } as const;
const refused = { status: "failed", reason: "provider_4xx" } as const;
const accepted = z.object({ id: z.string().min(1) });
const providerError = z.object({ name: z.string() });
const TIMEOUT_MS = 15_000;

export function unsubscribeHeaders(
  secret: string,
  apiUrl: string,
  spaceId: string,
  types: readonly string[],
  linkKeyVersion?: number,
) {
  if (!types.every(canUnsubscribe)) return {};
  const url = new URL("/email/unsubscribe", apiUrl);
  url.searchParams.set("t", signSubscription(secret, spaceId, types, linkKeyVersion));
  return {
    "List-Unsubscribe": `<${url.href}>`,
    "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
  };
}

async function prepare(env: EmailConfig, input: Envelope) {
  const {
    SUMDOOR_APP_URL: appUrl,
    SUMDOOR_API_URL: apiUrl,
    SUMDOOR_EMAIL_LINK_SECRET: secret,
  } = env;
  if (!appUrl || !apiUrl || !secret?.trim()) return null;
  const { notices, detail, firstAttemptAt } = input;
  const { subject, html, text } = await renderNoticeEmail({
    notices,
    detail,
    firstAttemptAt,
    appUrl,
  });
  const headers = unsubscribeHeaders(
    secret,
    apiUrl,
    input.spaceId,
    input.notices.map((n) => n.type),
    input.linkKeyVersion ?? undefined,
  );
  return { from: sender, to: input.to, subject, html, text, headers };
}

type Mail = NonNullable<Awaited<ReturnType<typeof prepare>>>;

async function resend(key: string, id: string, mail: Mail): Promise<Outcome> {
  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${key}`,
      "Idempotency-Key": id,
    },
    body: JSON.stringify(mail),
    signal: AbortSignal.timeout(TIMEOUT_MS),
    redirect: "error",
  });
  if (response.ok) {
    const { id: providerMessageId } = accepted.parse(await response.json());
    return { status: "sent", providerMessageId };
  }
  if (response.status === 409) {
    const error = providerError.safeParse(await response.json());
    if (error.data?.name === "invalid_idempotent_request")
      return { status: "failed", reason: "idempotency_conflict" };
    if (error.data?.name === "concurrent_idempotent_requests") return retry;
  }
  return response.status >= 500 || response.status === 429 || response.status === 408
    ? retry
    : refused;
}

async function mailpit(smtp: string, id: string, mail: Mail): Promise<Outcome> {
  const url = new URL(smtp);
  if (url.protocol !== "smtp:" || !["localhost", "127.0.0.1"].includes(url.hostname) || !url.port)
    return refused;
  const client = new SMTPClient({
    host: url.hostname,
    port: Number(url.port),
    timeout: TIMEOUT_MS,
  });
  const providerMessageId = `<${id}@mail.sumdoor.com>`;
  try {
    const { html, headers, ...plain } = mail;
    await client.sendAsync({
      ...plain,
      ...headers,
      "message-id": providerMessageId,
      attachment: { data: html, alternative: true },
    });
    return { status: "sent", providerMessageId };
  } finally {
    client.close();
  }
}

export async function transmit(env: EmailConfig, input: Envelope): Promise<Outcome> {
  const mail = await prepare(env, input).catch(() => null);
  if (!mail) return refused;
  if (stale(input.firstAttemptAt, Date.now())) return { status: "failed", reason: "stale" };
  try {
    const resendKey = env.RESEND_API_KEY?.trim();
    if (resendKey) return await resend(resendKey, input.deliveryId, mail);
    if (env.SMTP_URL) return await mailpit(env.SMTP_URL, input.deliveryId, mail);
    return refused;
  } catch {
    return retry;
  }
}
