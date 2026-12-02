import { createHash } from "node:crypto";
import { existsSync, lstatSync, readFileSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";

import { z } from "zod";

export const EXPECTED_SITE_URL = "https://app.sumdoor.com";
export const EXPECTED_DATA_API_SCHEMAS = ["graphql_public"] as const;
export const SMTP_ADMIN_EMAIL = "auth@mail.sumdoor.com";
export const SMTP_SENDER_NAME = "Sumdoor";

export const MANAGED_AUTH_KEYS = [
  "mailer_otp_length",
  "mailer_otp_exp",
  "mailer_subjects_magic_link",
  "mailer_subjects_email_change",
  "mailer_subjects_reauthentication",
  "mailer_templates_magic_link_content",
  "mailer_templates_email_change_content",
  "mailer_templates_reauthentication_content",
  "smtp_admin_email",
  "smtp_sender_name",
] as const;

export type ManagedAuthKey = (typeof MANAGED_AUTH_KEYS)[number];

export interface ManagedAuthConfig {
  readonly mailer_otp_length: number;
  readonly mailer_otp_exp: number;
  readonly mailer_subjects_magic_link: string;
  readonly mailer_subjects_email_change: string;
  readonly mailer_subjects_reauthentication: string;
  readonly mailer_templates_magic_link_content: string;
  readonly mailer_templates_email_change_content: string;
  readonly mailer_templates_reauthentication_content: string;
  readonly smtp_admin_email: string;
  readonly smtp_sender_name: string;
}

export type ManagedAuthValue = number | string;

export interface ManagedAuthDiff {
  readonly key: ManagedAuthKey;
  readonly desired: ManagedAuthValue;
  readonly remote: unknown;
}

export type LoadDesiredResult =
  | { readonly ok: true; readonly desired: ManagedAuthConfig }
  | { readonly ok: false; readonly problem: string };

export type SiteUrlCheck =
  | { readonly ok: true; readonly siteUrl: string }
  | { readonly ok: false; readonly actual: unknown; readonly expected: string };

export type PostgrestSchemaCheck =
  | { readonly ok: true; readonly schemas: readonly string[] }
  | { readonly ok: false; readonly actual: unknown; readonly expected: readonly string[] };

const TemplateEntrySchema = z.object({
  subject: z.string().min(1),
  content_path: z.string().min(1),
});

const LocalConfigSchema = z.object({
  auth: z.object({
    email: z.object({
      otp_length: z.number().int().min(6).max(8),
      otp_expiry: z.number().int().positive(),
      template: z.object({
        magic_link: TemplateEntrySchema,
        email_change: TemplateEntrySchema,
        reauthentication: TemplateEntrySchema,
      }),
    }),
  }),
});

const TEMPLATE_KEYS: ReadonlySet<ManagedAuthKey> = new Set([
  "mailer_templates_magic_link_content",
  "mailer_templates_email_change_content",
  "mailer_templates_reauthentication_content",
]);

function sha256Hex(value: string): string {
  return createHash("sha256").update(Buffer.from(value, "utf8")).digest("hex").slice(0, 12);
}

function isEscapingOrEmpty(rel: string): boolean {
  return rel === "" || isAbsolute(rel) || rel === ".." || rel.startsWith(`..${sep}`);
}

function readSafeTemplate(supabasePkgDir: string, contentPath: string): string | null {
  try {
    const candidate = resolve(supabasePkgDir, contentPath);
    const rel = relative(supabasePkgDir, candidate);
    if (isEscapingOrEmpty(rel) || !existsSync(candidate)) return null;
    if (lstatSync(candidate).isSymbolicLink()) return null;
    const realRoot = realpathSync(supabasePkgDir);
    const realFile = realpathSync(candidate);
    const realRel = relative(realRoot, realFile);
    if (isEscapingOrEmpty(realRel)) return null;
    if (!statSync(realFile).isFile()) return null;
    return readFileSync(realFile, "utf8");
  } catch {
    return null;
  }
}

function firstDiffOffset(a: Buffer, b: Buffer): number {
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i++) {
    if (a[i] !== b[i]) return i;
  }
  return len;
}

export function managedValuesEqual(desired: ManagedAuthValue, remote: unknown): boolean {
  if (typeof desired === "number") return typeof remote === "number" && remote === desired;
  if (typeof remote !== "string") return false;
  return Buffer.compare(Buffer.from(desired, "utf8"), Buffer.from(remote, "utf8")) === 0;
}

export function loadDesiredHostedAuth(repoRootDir: string): LoadDesiredResult {
  const supabasePkgDir = join(repoRootDir, "packages/supabase");
  const configPath = join(supabasePkgDir, "supabase/config.toml");
  if (!existsSync(configPath)) {
    return { ok: false, problem: `missing ${configPath}` };
  }
  let parsedToml: unknown;
  try {
    parsedToml = Bun.TOML.parse(readFileSync(configPath, "utf8"));
  } catch (error) {
    return { ok: false, problem: `cannot parse config.toml: ${String(error)}` };
  }
  const config = LocalConfigSchema.safeParse(parsedToml);
  if (!config.success) {
    return { ok: false, problem: `config.toml auth.email block invalid: ${config.error.message}` };
  }
  const { email } = config.data.auth;
  const magicLink = readSafeTemplate(supabasePkgDir, email.template.magic_link.content_path);
  const emailChange = readSafeTemplate(supabasePkgDir, email.template.email_change.content_path);
  const reauth = readSafeTemplate(supabasePkgDir, email.template.reauthentication.content_path);
  if (magicLink === null || emailChange === null || reauth === null) {
    return {
      ok: false,
      problem: "one or more rendered auth templates are missing or outside packages/supabase",
    };
  }
  for (const [name, html] of [
    ["magic_link", magicLink],
    ["email_change", emailChange],
    ["reauthentication", reauth],
  ] as const) {
    if (!html.includes("{{.Token}}")) {
      return { ok: false, problem: `template ${name} does not contain {{.Token}}` };
    }
  }
  if (!magicLink.includes("{{.SiteURL}}/verify?token_hash={{.TokenHash}}")) {
    return {
      ok: false,
      problem: "template magic_link does not contain {{.SiteURL}}/verify?token_hash={{.TokenHash}}",
    };
  }
  return {
    ok: true,
    desired: {
      mailer_otp_length: email.otp_length,
      mailer_otp_exp: email.otp_expiry,
      mailer_subjects_magic_link: email.template.magic_link.subject,
      mailer_subjects_email_change: email.template.email_change.subject,
      mailer_subjects_reauthentication: email.template.reauthentication.subject,
      mailer_templates_magic_link_content: magicLink,
      mailer_templates_email_change_content: emailChange,
      mailer_templates_reauthentication_content: reauth,
      smtp_admin_email: SMTP_ADMIN_EMAIL,
      smtp_sender_name: SMTP_SENDER_NAME,
    },
  };
}

export function checkSiteUrl(remoteAuth: Readonly<Record<string, unknown>>): SiteUrlCheck {
  const actual = remoteAuth.site_url;
  if (actual === EXPECTED_SITE_URL) {
    return { ok: true, siteUrl: actual };
  }
  return { ok: false, actual, expected: EXPECTED_SITE_URL };
}

export function checkPostgrestSchemas(
  remotePostgrest: Readonly<Record<string, unknown>>,
): PostgrestSchemaCheck {
  const raw = remotePostgrest.db_schema;
  if (typeof raw !== "string") {
    return { ok: false, actual: raw, expected: EXPECTED_DATA_API_SCHEMAS };
  }
  const schemas = raw
    .split(",")
    .map((token) => token.trim())
    .filter((token) => token !== "");
  const matches =
    schemas.length === EXPECTED_DATA_API_SCHEMAS.length &&
    schemas.every((schema, index) => schema === EXPECTED_DATA_API_SCHEMAS[index]);
  return matches
    ? { ok: true, schemas }
    : { ok: false, actual: schemas, expected: EXPECTED_DATA_API_SCHEMAS };
}

export function diffManagedAuth(
  desired: ManagedAuthConfig,
  remoteAuth: Readonly<Record<string, unknown>>,
): readonly ManagedAuthDiff[] {
  const diffs: ManagedAuthDiff[] = [];
  for (const key of MANAGED_AUTH_KEYS) {
    const expected = desired[key];
    const actual = remoteAuth[key];
    if (!managedValuesEqual(expected, actual)) {
      diffs.push({ key, desired: expected, remote: actual });
    }
  }
  return diffs;
}

export function buildPatchPayload(
  diffs: readonly ManagedAuthDiff[],
): Record<string, ManagedAuthValue> {
  const patch: Record<string, ManagedAuthValue> = {};
  for (const diff of diffs) {
    patch[diff.key] = diff.desired;
  }
  return patch;
}

function formatScalarDiff(diff: ManagedAuthDiff): string {
  return `  ~ ${diff.key}: ${JSON.stringify(diff.remote)} -> ${JSON.stringify(diff.desired)}`;
}

function formatTemplateDiff(diff: ManagedAuthDiff): string {
  const desiredStr = String(diff.desired);
  const desiredBuf = Buffer.from(desiredStr, "utf8");
  if (typeof diff.remote !== "string") {
    return `  ~ ${diff.key}: remote=${JSON.stringify(diff.remote)} -> desired=${desiredBuf.length} bytes (sha256:${sha256Hex(desiredStr)})`;
  }
  const remoteBuf = Buffer.from(diff.remote, "utf8");
  const offset = firstDiffOffset(remoteBuf, desiredBuf);
  return `  ~ ${diff.key}: remote=${remoteBuf.length} bytes (sha256:${sha256Hex(diff.remote)}) -> desired=${desiredBuf.length} bytes (sha256:${sha256Hex(desiredStr)}) [first byte diff at ${offset}]`;
}

export function formatDiffReport(params: {
  readonly ref: string;
  readonly mode: "dry-run" | "apply";
  readonly siteUrl: SiteUrlCheck;
  readonly postgrest: PostgrestSchemaCheck;
  readonly diffs: readonly ManagedAuthDiff[];
}): string {
  const lines: string[] = [];
  lines.push(`hosted-auth (${params.mode}) ref=${params.ref}`);
  lines.push(
    params.siteUrl.ok
      ? `site_url: ok (${params.siteUrl.siteUrl})`
      : `site_url: MISMATCH (actual=${JSON.stringify(params.siteUrl.actual)}, expected=${JSON.stringify(params.siteUrl.expected)})`,
  );
  lines.push(
    params.postgrest.ok
      ? `postgrest.db_schema: ok (${params.postgrest.schemas.join(", ")})`
      : `postgrest.db_schema: MISMATCH (actual=${JSON.stringify(params.postgrest.actual)}, expected=${JSON.stringify(params.postgrest.expected)})`,
  );
  if (params.diffs.length === 0) {
    lines.push(`managed keys: all ${MANAGED_AUTH_KEYS.length} keys match byte-for-byte`);
  } else {
    lines.push(`managed keys differing (${params.diffs.length}/${MANAGED_AUTH_KEYS.length}):`);
    for (const diff of params.diffs) {
      lines.push(TEMPLATE_KEYS.has(diff.key) ? formatTemplateDiff(diff) : formatScalarDiff(diff));
    }
  }
  return `${lines.join("\n")}\n`;
}
