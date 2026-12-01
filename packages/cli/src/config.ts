import { randomBytes } from "node:crypto";
import {
  chmodSync,
  closeSync,
  constants,
  existsSync,
  fstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { CliError, EXIT_CODES, type ExitCode } from "./errors";

export const DEFAULT_PROFILE_NAME = "default";
export const DEFAULT_API_URL = "https://api.sumdoor.com";
export const CONFIG_FILE_MODE = 0o600;
const CONFIG_DIR_MODE = 0o700;
const REFRESH_LOCK_STALE_MS = 30_000;
const REFRESH_LOCK_TIMEOUT_MS = 15_000;
const REFRESH_LOCK_POLL_MS = 25;
const RESERVED_OBJECT_KEYS = new Set(["__proto__", "constructor", "prototype"]);

export function isReservedObjectKey(key: string): boolean {
  return RESERVED_OBJECT_KEYS.has(key);
}

function assertSafeProfileName(name: string, exitCode: ExitCode): string {
  if (isReservedObjectKey(name)) {
    throw new CliError(exitCode, `Profile name "${name}" is reserved and cannot be used`);
  }
  return name;
}

function defineOwnProperty<T>(target: Record<string, T>, key: string, value: T): void {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    configurable: true,
    writable: true,
  });
}

export type OAuthProfileConfig = Readonly<{
  readonly apiUrl: string;
  readonly authKind: "oauth";
  readonly clientId: string;
  readonly accessToken: string;
  readonly refreshToken: string;
  readonly expiresAt: number;
  readonly scope: string;
  readonly tokenEndpoint?: string | undefined;
}>;

export type ApiKeyProfileConfig = Readonly<{
  readonly apiUrl: string;
  readonly authKind: "api_key";
  readonly apiKey: string;
}>;

export type ProfileConfig = OAuthProfileConfig | ApiKeyProfileConfig;

export type CliConfig = Readonly<{
  readonly activeProfile: string;
  readonly profiles: Readonly<Record<string, ProfileConfig>>;
}>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readRequiredString(record: Record<string, unknown>, key: string, ctx: string): string {
  const value = record[key];
  if (typeof value !== "string" || value.trim() === "") {
    throw new CliError(EXIT_CODES.ERROR, `Invalid CLI config: ${ctx}.${key} must be a string`);
  }
  return value;
}

function parseProfileConfig(name: string, raw: unknown): ProfileConfig {
  if (!isRecord(raw)) {
    throw new CliError(EXIT_CODES.ERROR, `Invalid CLI config: profile "${name}" must be an object`);
  }
  const apiUrl = readRequiredString(raw, "apiUrl", `profiles.${name}`);
  const authKind = raw.authKind;
  if (authKind === "api_key") {
    return {
      apiUrl,
      authKind: "api_key",
      apiKey: readRequiredString(raw, "apiKey", `profiles.${name}`),
    };
  }
  if (authKind === "oauth") {
    const expiresAt = raw.expiresAt;
    if (typeof expiresAt !== "number" || !Number.isFinite(expiresAt)) {
      throw new CliError(
        EXIT_CODES.ERROR,
        `Invalid CLI config: profiles.${name}.expiresAt must be a finite timestamp`,
      );
    }
    const tokenEndpoint =
      typeof raw.tokenEndpoint === "string" && raw.tokenEndpoint.trim() !== ""
        ? raw.tokenEndpoint
        : undefined;
    return {
      apiUrl,
      authKind: "oauth",
      clientId: readRequiredString(raw, "clientId", `profiles.${name}`),
      accessToken: readRequiredString(raw, "accessToken", `profiles.${name}`),
      refreshToken: readRequiredString(raw, "refreshToken", `profiles.${name}`),
      expiresAt,
      scope: readRequiredString(raw, "scope", `profiles.${name}`),
      ...(tokenEndpoint !== undefined ? { tokenEndpoint } : {}),
    };
  }
  throw new CliError(
    EXIT_CODES.ERROR,
    `Invalid CLI config: profiles.${name}.authKind must be "oauth" or "api_key"`,
  );
}

/** Parses and validates a CLI configuration JSON document. */
export function parseCliConfig(raw: unknown): CliConfig {
  if (!isRecord(raw)) {
    throw new CliError(EXIT_CODES.ERROR, "Invalid CLI config: expected a JSON object");
  }
  const activeProfile = assertSafeProfileName(
    typeof raw.activeProfile === "string" && raw.activeProfile.trim() !== ""
      ? raw.activeProfile.trim()
      : DEFAULT_PROFILE_NAME,
    EXIT_CODES.ERROR,
  );
  const rawProfiles = raw.profiles ?? {};
  if (!isRecord(rawProfiles)) {
    throw new CliError(EXIT_CODES.ERROR, "Invalid CLI config: profiles must be an object");
  }
  const profiles: Record<string, ProfileConfig> = {};
  for (const [name, entry] of Object.entries(rawProfiles)) {
    assertSafeProfileName(name, EXIT_CODES.ERROR);
    defineOwnProperty(profiles, name, parseProfileConfig(name, entry));
  }
  return { activeProfile, profiles };
}

export function resolveConfigPath(
  env: Readonly<Record<string, string | undefined>> = process.env,
): string {
  const explicit = env.SUMDOOR_CONFIG_PATH?.trim();
  if (explicit !== undefined && explicit !== "") return explicit;
  const xdg = env.XDG_CONFIG_HOME?.trim();
  const base = xdg !== undefined && xdg !== "" ? xdg : join(homedir(), ".config");
  return join(base, "sumdoor", "config.json");
}

export function emptyCliConfig(): CliConfig {
  return { activeProfile: DEFAULT_PROFILE_NAME, profiles: {} };
}

export function readCliConfig(configPath: string): CliConfig {
  if (!existsSync(configPath)) return emptyCliConfig();
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(configPath, "utf8"));
  } catch {
    throw new CliError(EXIT_CODES.ERROR, `Could not parse CLI config at ${configPath}`);
  }
  return parseCliConfig(parsed);
}

/** Atomically writes the CLI config with 0600 permissions (ADR 0006 D8). */
export function writeCliConfig(configPath: string, config: CliConfig): void {
  const dir = dirname(configPath);
  mkdirSync(dir, { recursive: true, mode: CONFIG_DIR_MODE });
  const tempPath = `${configPath}.${randomBytes(6).toString("hex")}.tmp`;
  writeFileSync(tempPath, `${JSON.stringify(config, null, 2)}\n`, { mode: CONFIG_FILE_MODE });
  chmodSync(tempPath, CONFIG_FILE_MODE);
  renameSync(tempPath, configPath);
  chmodSync(configPath, CONFIG_FILE_MODE);
}

export function resolveProfileName(config: CliConfig, explicit?: string): string {
  const trimmed = explicit?.trim();
  const resolved = trimmed !== undefined && trimmed !== "" ? trimmed : config.activeProfile;
  return assertSafeProfileName(resolved, EXIT_CODES.USAGE);
}

export function getProfile(config: CliConfig, profileName?: string): ProfileConfig | undefined {
  const name = resolveProfileName(config, profileName);
  return Object.hasOwn(config.profiles, name) ? config.profiles[name] : undefined;
}

export function withUpdatedProfile(
  config: CliConfig,
  profileName: string,
  profile: ProfileConfig,
  makeActive = false,
): CliConfig {
  assertSafeProfileName(profileName, EXIT_CODES.USAGE);
  const profiles: Record<string, ProfileConfig> = {};
  for (const [existingName, existingProfile] of Object.entries(config.profiles)) {
    if (!isReservedObjectKey(existingName)) {
      defineOwnProperty(profiles, existingName, existingProfile);
    }
  }
  defineOwnProperty(profiles, profileName, profile);
  return {
    activeProfile: makeActive ? profileName : config.activeProfile,
    profiles,
  };
}

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isErrnoWithCode(error: unknown, code: string): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === code;
}

type LockOptions = Readonly<{
  readonly staleMs?: number | undefined;
  readonly timeoutMs?: number | undefined;
}>;

async function withFileLock<T>(
  lockPath: string,
  label: string,
  fn: () => Promise<T>,
  options: LockOptions = {},
): Promise<T> {
  const dir = dirname(lockPath);
  mkdirSync(dir, { recursive: true, mode: CONFIG_DIR_MODE });
  const staleMs = options.staleMs ?? REFRESH_LOCK_STALE_MS;
  const timeoutMs = options.timeoutMs ?? REFRESH_LOCK_TIMEOUT_MS;
  const deadline = Date.now() + timeoutMs;

  let lockIno: number | undefined;
  while (lockIno === undefined) {
    try {
      const fd = openSync(
        lockPath,
        constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY,
        CONFIG_FILE_MODE,
      );
      try {
        writeFileSync(fd, `${JSON.stringify({ pid: process.pid, createdAt: Date.now() })}\n`);
        lockIno = fstatSync(fd).ino;
      } finally {
        closeSync(fd);
      }
    } catch (error) {
      if (!isErrnoWithCode(error, "EEXIST")) throw error;
      try {
        const stats = statSync(lockPath);
        if (Date.now() - stats.mtimeMs >= staleMs) {
          try {
            unlinkSync(lockPath);
          } catch (unlinkError) {
            if (!isErrnoWithCode(unlinkError, "ENOENT")) throw unlinkError;
          }
          continue;
        }
      } catch (statError) {
        if (isErrnoWithCode(statError, "ENOENT")) continue;
        throw statError;
      }
      if (Date.now() >= deadline) {
        throw new CliError(EXIT_CODES.AUTH, `Timed out waiting for ${label}`);
      }
      await sleepMs(REFRESH_LOCK_POLL_MS);
    }
  }

  let outcome:
    | { readonly ok: true; readonly value: T }
    | { readonly ok: false; readonly error: unknown };
  try {
    outcome = { ok: true, value: await fn() };
  } catch (error) {
    outcome = { ok: false, error };
  }
  try {
    if (statSync(lockPath).ino === lockIno) {
      unlinkSync(lockPath);
    }
  } catch (cleanupError) {
    if (outcome.ok && !isErrnoWithCode(cleanupError, "ENOENT")) {
      throw cleanupError;
    }
  }
  if (!outcome.ok) throw outcome.error;
  return outcome.value;
}

/** Acquires a cross-process exclusive lock file to serialize OAuth refreshes for one profile. */
export async function withProfileRefreshLock<T>(
  configPath: string,
  profileName: string,
  fn: () => Promise<T>,
  options: LockOptions = {},
): Promise<T> {
  assertSafeProfileName(profileName, EXIT_CODES.USAGE);
  const lockPath = `${configPath}.${encodeURIComponent(profileName)}.refresh.lock`;
  return withFileLock(
    lockPath,
    `concurrent OAuth token refresh on profile "${profileName}"`,
    fn,
    options,
  );
}

/** Atomically reads, merges one profile, and writes the CLI config under a config-wide lock. */
export async function updateCliConfigProfile(
  configPath: string,
  profileName: string,
  profile: ProfileConfig,
  makeActive = false,
  options: LockOptions = {},
): Promise<CliConfig> {
  assertSafeProfileName(profileName, EXIT_CODES.USAGE);
  const lockPath = `${configPath}.write.lock`;
  return withFileLock(
    lockPath,
    `CLI config write lock on "${configPath}"`,
    async () => {
      const latest = readCliConfig(configPath);
      const next = withUpdatedProfile(latest, profileName, profile, makeActive);
      writeCliConfig(configPath, next);
      return next;
    },
    options,
  );
}
