import { parse } from "tldts";

// Source: DZ-75
export const LOGO_UPLOAD_MAX_BYTES = 1_048_576;
export const LOGO_UPLOAD_MAX_PX = 2048;

// Source: 35_merchants.sql, merchants_domain_check
const HOSTNAME =
  /^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+([a-z]{2,63}|xn--[a-z0-9-]{1,58}[a-z0-9])$/;

export function logoDomain(value: string | null | undefined) {
  const domain = value?.trim().toLowerCase();
  return domain && domain.length <= 253 && HOSTNAME.test(domain) ? domain : undefined;
}

// Source: DZ-75
export const SUBMISSIONS_OPEN_MAX = 10;
export const SUBMISSIONS_PER_7D_MAX = 20;
export const SUBMISSION_WINDOW_DAYS = 7;
export const REJECTIONS_PAUSE = { count: 3, windowDays: 30, pauseDays: 30 } as const;
export const PROMOTION_MIN_SPACES = 3;
export const PROMOTION_MIN_SHARE = 0.75;
export const INDEPENDENT_SPACE_MIN_AGE_DAYS = 14;
export const DEDUP_TRGM_MIN = 0.6;
export const LOGO_BASE64_MAX = 4 * Math.ceil(LOGO_UPLOAD_MAX_BYTES / 3);

const DAY_SECONDS = 86_400;

interface SubmissionHistory {
  readonly now: number;
  readonly open: number;
  readonly submitted: readonly number[];
  readonly rejected: readonly number[];
}

export function submissionQuota({ now, open, submitted, rejected }: SubmissionHistory) {
  const pause = REJECTIONS_PAUSE.pauseDays * DAY_SECONDS;
  const rejectionWindow = REJECTIONS_PAUSE.windowDays * DAY_SECONDS;
  const decisions = [...rejected].sort((a, b) => b - a);
  const trigger = decisions.find((at, index) => {
    const first = decisions[index + REJECTIONS_PAUSE.count - 1];
    return at + pause > now && first !== undefined && first > at - rejectionWindow;
  });
  if (trigger !== undefined) {
    const count = decisions.filter((at) => at <= trigger && at > trigger - rejectionWindow).length;
    return { reason: "rejections_pause", count, reopensAt: trigger + pause } as const;
  }
  const week = SUBMISSION_WINDOW_DAYS * DAY_SECONDS;
  const recent = submitted.filter((at) => at > now - week).sort((a, b) => b - a);
  const lastSlot = recent[SUBMISSIONS_PER_7D_MAX - 1];
  if (lastSlot !== undefined)
    return {
      reason: "weekly_submissions",
      count: recent.length,
      reopensAt: lastSlot + week,
    } as const;
  // Source: DS-365
  if (open >= SUBMISSIONS_OPEN_MAX)
    return { reason: "open_submissions", count: open, reopensAt: now + DAY_SECONDS } as const;
  return null;
}

export function validMerchantText(value: string) {
  return !value.includes("\0") && !/\p{Cs}/u.test(value);
}

export function validDisplayName(value: string) {
  return !/[\p{Cc}\p{Cs}]/u.test(value) && /[^\s\p{Cc}\p{Cf}\p{Cs}]/u.test(value);
}

export function validProposedName(value: string) {
  return (
    validDisplayName(value) &&
    Array.from(value).length <= 80 &&
    value === value.normalize("NFC") &&
    !/[\p{Bidi_Control}:/\\@?#%]|[\p{L}\p{N}]\.[\p{L}\p{N}]/u.test(value)
  );
}

export function registrableDomain(value: string) {
  if (!/^[\p{L}\p{M}\p{N}.-]+$/u.test(value)) return;
  const url = URL.parse(`https://${value}`);
  const host = logoDomain(url?.hostname);
  if (!host) return;
  const { domain, isIcann, isPrivate } = parse(host, {
    extractHostname: false,
    allowPrivateDomains: true,
  });
  return domain && !domain.startsWith("www.") && (isIcann || isPrivate) ? domain : undefined;
}
