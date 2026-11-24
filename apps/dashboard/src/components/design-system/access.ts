export interface DesignSystemAccessInput {
  readonly vercelEnv: string | undefined;
  readonly isPlatformAdmin: boolean;
}

// Source: ADR 0007 D7; B06/S3 (open outside production; Platform Admin only in production).
// Uses VERCEL_ENV, never NODE_ENV, so local and CI `next start` runs keep access open.
export function canAccessDesignSystem({
  vercelEnv,
  isPlatformAdmin,
}: DesignSystemAccessInput): boolean {
  if (vercelEnv !== "production") return true;
  return isPlatformAdmin;
}
