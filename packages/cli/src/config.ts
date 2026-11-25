import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { CliError, EXIT_CODES, type ExitCode } from "./errors";

export const DEFAULT_PROFILE_NAME = "default";
export const DEFAULT_API_URL = "https://api.nech.ai";
export const CONFIG_FILE_MODE = 0o600;
const CONFIG_DIR_MODE = 0o700;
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
  const explicit = env.NECH_CONFIG_PATH?.trim();
  if (explicit !== undefined && explicit !== "") return explicit;
  const xdg = env.XDG_CONFIG_HOME?.trim();
  const base = xdg !== undefined && xdg !== "" ? xdg : join(homedir(), ".config");
  return join(base, "nech", "config.json");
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
