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
