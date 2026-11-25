import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline/promises";
import { Command, CommanderError } from "commander";
import { ensureValidBearerToken, type FetchLike, normalizeBaseUrl, runLoopbackLogin } from "./auth";
import {
  DEFAULT_API_URL,
  getProfile,
  isReservedObjectKey,
  readCliConfig,
  resolveConfigPath,
  resolveProfileName,
  withUpdatedProfile,
  writeCliConfig,
} from "./config";
import { CliError, EXIT_CODES, type ExitCode } from "./errors";
import { type CliCommandEvent, requestRestDoor } from "./http";
import { formatOutput, resolveOutputMode } from "./output";

export const CLI_VERSION = "0.1.0";

export type CliRuntimeIo = Readonly<{
  readonly stdout?: ((text: string) => void) | undefined;
  readonly stderr?: ((text: string) => void) | undefined;
  readonly isTTY?: boolean | undefined;
  readonly readStdin?: (() => Promise<string>) | undefined;
  readonly confirmPrompt?: ((effect: string) => Promise<boolean>) | undefined;
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
  readonly fetch?: FetchLike | undefined;
  readonly openBrowser?: ((url: string) => void | Promise<void>) | undefined;
  readonly now?: (() => number) | undefined;
  readonly loginTimeoutMs?: number | undefined;
  readonly onCommandEvent?: ((event: CliCommandEvent) => void) | undefined;
}>;

type GlobalOptions = Readonly<{
  readonly json?: boolean;
  readonly table?: boolean;
  readonly agent?: boolean;
  readonly profile?: string;
  readonly yes?: boolean;
  readonly dryRun?: boolean;
  readonly stdin?: boolean;
  readonly apiUrl?: string;
}>;

async function readProcessStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk, "utf8") : Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString("utf8");
}

async function promptTerminalConfirm(effect: string): Promise<boolean> {
  if (process.stdin.isTTY !== true || process.stdout.isTTY !== true) return false;
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = await rl.question(`${effect}\nProceed? [y/N] `);
    return answer.trim().toLowerCase() === "y" || answer.trim().toLowerCase() === "yes";
  } finally {
    rl.close();
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readGlobalOptions(command: Command): GlobalOptions {
  const raw: unknown = command.optsWithGlobals();
  if (!isRecord(raw)) return {};
  return {
    json: raw.json === true,
    table: raw.table === true,
    agent: raw.agent === true,
    profile: typeof raw.profile === "string" ? raw.profile : undefined,
    yes: raw.yes === true,
    dryRun: raw.dryRun === true,
    stdin: raw.stdin === true,
    apiUrl: typeof raw.apiUrl === "string" ? raw.apiUrl : undefined,
  };
}

function readStringOpt(opts: Record<string, unknown>, key: string): string | undefined {
  const value = opts[key];
  return typeof value === "string" ? value : undefined;
}

/** Builds the commander CLI program with all global flags, auth commands, and profile commands. */
export function createCliProgram(io: CliRuntimeIo = {}): Command {
  const stdout = io.stdout ?? ((text: string) => process.stdout.write(text));
  const stderr = io.stderr ?? ((text: string) => process.stderr.write(text));
  const env = io.env ?? process.env;
  const isTTY = io.isTTY ?? process.stdout.isTTY;
  const readStdin = io.readStdin ?? readProcessStdin;
  const confirmPrompt = io.confirmPrompt ?? promptTerminalConfirm;
  const configPath = resolveConfigPath(env);

  const print = (data: unknown, globals: GlobalOptions) => {
    const mode = resolveOutputMode(globals, isTTY);
    stdout(formatOutput(data, mode, isTTY));
  };

  const resolveApiUrl = (globals: GlobalOptions, fallback?: string): string => {
    const chosen =
      globals.apiUrl?.trim() || env.NECH_API_URL?.trim() || fallback || DEFAULT_API_URL;
    return normalizeBaseUrl(chosen);
  };

  const resolveAuthenticated = async (globals: GlobalOptions) => {
    const config = readCliConfig(configPath);
    const profileName = resolveProfileName(config, globals.profile);
    const profile = getProfile(config, profileName);
    if (profile === undefined) {
      throw new CliError(
        EXIT_CODES.AUTH,
        `Profile "${profileName}" is not signed in. Run \`nech auth login\` or \`nech auth token --token-stdin\`.`,
      );
    }
    const apiUrl = resolveApiUrl(globals, profile.apiUrl);
    const storedApiUrl = normalizeBaseUrl(profile.apiUrl);
    const requestedUrl = URL.parse(apiUrl);
    const storedUrl = URL.parse(storedApiUrl);
    if (requestedUrl === null || storedUrl === null || requestedUrl.origin !== storedUrl.origin) {
      throw new CliError(
        EXIT_CODES.AUTH,
        `Refusing to send stored credentials for profile "${profileName}" (${profile.apiUrl}) to different origin ${apiUrl}`,
      );
    }
    const token = await ensureValidBearerToken({
      profile,
      profileName,
      configPath,
      fetch: io.fetch,
      now: io.now,
    });
    return { profile, profileName, token, apiUrl };
  };

  const program = new Command();
  program
    .name("nech")
    .description("Command-line interface for Nech")
    .version(CLI_VERSION)
    .option("--json", "Output JSON (default when stdout is piped)")
    .option("--table", "Output formatted table")
    .option("--agent", "Agent mode (JSON output, no prompts, no spinners)")
    .option("--profile <name>", "Named profile from ~/.config/nech/config.json")
    .option("--yes", "Automatically confirm destructive operations")
    .option("--dry-run", "Preview mutations without applying changes")
    .option("--stdin", "Read structured command input JSON from stdin")
    .option("--api-url <url>", "Override Nech API base URL")
    .exitOverride()
    .configureOutput({
      writeOut: stdout,
      writeErr: stderr,
    });

  const emitCommandEvent = (command: string, exitCode: number) => {
    io.onCommandEvent?.({
      event: "CLI Command",
      command,
      requestId: randomUUID(),
      exitCode,
    });
  };

  const trackCommand = async (
    command: string,
    fn: (onCommandEvent: (event: CliCommandEvent) => void) => Promise<void>,
  ): Promise<void> => {
    let emitted = false;
    const forward = (event: CliCommandEvent) => {
      emitted = true;
      io.onCommandEvent?.(event);
    };
    try {
      await fn(forward);
      if (!emitted) emitCommandEvent(command, EXIT_CODES.OK);
    } catch (error) {
      if (!emitted) {
        const code = error instanceof CliError ? error.exitCode : EXIT_CODES.ERROR;
        emitCommandEvent(command, code);
      }
      throw error;
    }
  };

  const auth = program.command("auth").description("Authenticate the CLI against Nech");

  auth
    .command("login")
    .description("Sign in via OAuth 2.1 DCR + PKCE loopback flow")
    .option("--no-browser", "Print the consent URL instead of opening a browser")
    .option("--scope <scope>", "Requested OAuth scope", "read")
    .action(async (localOpts: Record<string, unknown>, cmd: Command) => {
      await trackCommand("auth login", async () => {
        const globals = readGlobalOptions(cmd);
        if (globals.agent === true) {
          throw new CliError(
            EXIT_CODES.USAGE,
            "Interactive OAuth login cannot run in --agent mode. Use `nech auth token --token-stdin` instead.",
          );
        }
        const config = readCliConfig(configPath);
        const profileName = resolveProfileName(config, globals.profile);
        const apiUrl = resolveApiUrl(globals, getProfile(config, profileName)?.apiUrl);
        const noBrowser = localOpts.browser === false;
        const scope = readStringOpt(localOpts, "scope") ?? "read";
        const result = await runLoopbackLogin({
          apiUrl,
          configPath,
          profileName,
          scope,
          noBrowser,
          timeoutMs: io.loginTimeoutMs,
          fetch: io.fetch,
          openBrowser: io.openBrowser,
          now: io.now,
          onAuthorizeUrl: (url) => {
            if (noBrowser) {
              stderr(`Open this URL to sign in:\n${url}\n`);
            }
          },
        });
        print(result, globals);
      });
    });

  auth
    .command("token")
    .description("Store a personal API key read from stdin")
    .requiredOption("--token-stdin", "Read API key from standard input")
    .action(async (_localOpts: Record<string, unknown>, cmd: Command) => {
      await trackCommand("auth token", async () => {
        const globals = readGlobalOptions(cmd);
        const rawToken = (await readStdin()).trim();
        if (rawToken === "") {
          throw new CliError(EXIT_CODES.USAGE, "No API key provided on stdin");
        }
        if (!rawToken.startsWith("nech_pat_")) {
          throw new CliError(EXIT_CODES.USAGE, "API key must begin with nech_pat_");
        }
        const config = readCliConfig(configPath);
        const profileName = resolveProfileName(config, globals.profile);
        const apiUrl = resolveApiUrl(globals, getProfile(config, profileName)?.apiUrl);
        writeCliConfig(
          configPath,
          withUpdatedProfile(
            config,
            profileName,
            { apiUrl, authKind: "api_key", apiKey: rawToken },
            true,
          ),
        );
        print({ profile: profileName, apiUrl, authKind: "api_key", stored: true }, globals);
      });
    });

  auth
    .command("whoami")
    .description("Show the authenticated Nech profile")
    .action(async (_localOpts: Record<string, unknown>, cmd: Command) => {
      await trackCommand("auth whoami", async (onCommandEvent) => {
        const globals = readGlobalOptions(cmd);
        const { profile, profileName, token, apiUrl } = await resolveAuthenticated(globals);
        const data = await requestRestDoor({
          apiUrl,
          method: "GET",
          path: "/profile",
          token,
          fetch: io.fetch,
          commandName: "auth whoami",
          onCommandEvent,
        });
        print({ profile: profileName, authKind: profile.authKind, apiUrl, user: data }, globals);
      });
    });

  const profileCmd = program.command("profile").description("Read and update your Nech profile");

  profileCmd
    .command("get")
    .description("Read the authenticated User and Space profile")
    .action(async (_localOpts: Record<string, unknown>, cmd: Command) => {
      await trackCommand("profile get", async (onCommandEvent) => {
        const globals = readGlobalOptions(cmd);
        const { token, apiUrl } = await resolveAuthenticated(globals);
        const data = await requestRestDoor({
          apiUrl,
          method: "GET",
          path: "/profile",
          token,
          fetch: io.fetch,
          commandName: "profile get",
          onCommandEvent,
        });
        print(data, globals);
      });
    });

  profileCmd
    .command("options")
    .description("List selectable home countries and Base currencies")
    .action(async (_localOpts: Record<string, unknown>, cmd: Command) => {
      await trackCommand("profile options", async (onCommandEvent) => {
        const globals = readGlobalOptions(cmd);
        const { token, apiUrl } = await resolveAuthenticated(globals);
        const data = await requestRestDoor({
          apiUrl,
          method: "GET",
          path: "/profile/options",
          token,
          fetch: io.fetch,
          commandName: "profile options",
          onCommandEvent,
        });
        print(data, globals);
      });
    });

  profileCmd
    .command("update")
    .description("Update profile settings, home country, or Base currency")
    .option("--full-name <name>", "Display name")
    .option("--locale <locale>", "Formatting locale")
    .option("--timezone <timezone>", "IANA timezone")
    .option("--date-format <format>", "Date format preference")
    .option("--number-format <format>", "Number format preference")
    .option("--home-country <code>", "ISO 3166-1 alpha-2 country code")
    .option("--base-currency <code>", "ISO 4217 currency code")
    .action(async (localOpts: Record<string, unknown>, cmd: Command) => {
      await trackCommand("profile update", async (onCommandEvent) => {
        const globals = readGlobalOptions(cmd);
        const payload: Record<string, unknown> = {};
        if (globals.stdin === true) {
          const raw = (await readStdin()).trim();
          let parsed: unknown;
          try {
            parsed = JSON.parse(raw);
          } catch {
            throw new CliError(EXIT_CODES.USAGE, "Input from --stdin is not valid JSON");
          }
          if (!isRecord(parsed)) {
            throw new CliError(EXIT_CODES.USAGE, "Input from --stdin must be a JSON object");
          }
          for (const [key, value] of Object.entries(parsed)) {
            if (isReservedObjectKey(key)) {
              throw new CliError(
                EXIT_CODES.USAGE,
                `Input from --stdin contains reserved key "${key}"`,
              );
            }
            Object.defineProperty(payload, key, {
              value,
              enumerable: true,
              configurable: true,
              writable: true,
            });
          }
        }
        const fieldMap: ReadonlyArray<readonly [string, string]> = [
          ["fullName", "fullName"],
          ["locale", "locale"],
          ["timezone", "timezone"],
          ["dateFormat", "dateFormat"],
          ["numberFormat", "numberFormat"],
          ["homeCountry", "homeCountry"],
          ["baseCurrency", "baseCurrency"],
        ];
        for (const [optKey, bodyKey] of fieldMap) {
          const value = readStringOpt(localOpts, optKey);
          if (value !== undefined) payload[bodyKey] = value;
        }
        if (Object.keys(payload).length === 0) {
          throw new CliError(
            EXIT_CODES.USAGE,
            "Provide at least one profile field flag or pass JSON with --stdin",
          );
        }
        if (globals.dryRun === true) {
          const dryData = await requestRestDoor({
            apiUrl: resolveApiUrl(globals),
            method: "PATCH",
            path: "/profile",
            token: "",
            body: payload,
            dryRun: true,
            commandName: "profile update",
            onCommandEvent,
          });
          print(dryData, globals);
          return;
        }
        const { token, apiUrl } = await resolveAuthenticated(globals);
        const data = await requestRestDoor({
          apiUrl,
          method: "PATCH",
          path: "/profile",
          token,
          body: payload,
          yes: globals.yes,
          dryRun: globals.dryRun,
          agent: globals.agent,
          confirmPrompt,
          fetch: io.fetch,
          commandName: "profile update",
          onCommandEvent,
        });
        print(data, globals);
      });
    });

  return program;
}

/** Runs the CLI against `argv` and returns an ADR 0006 D7 typed exit code without calling process.exit. */
export async function runCli(argv: readonly string[], io: CliRuntimeIo = {}): Promise<ExitCode> {
  const stderr = io.stderr ?? ((text: string) => process.stderr.write(text));
  const program = createCliProgram(io);
  try {
    await program.parseAsync([...argv]);
    return EXIT_CODES.OK;
  } catch (error) {
    if (error instanceof CommanderError) {
      if (error.exitCode === 0) return EXIT_CODES.OK;
      return EXIT_CODES.USAGE;
    }
    if (error instanceof CliError) {
      const parts = [error.message];
      if (error.reason !== undefined) parts.push(`Reason: ${error.reason}`);
      if (error.requiredScope !== undefined) parts.push(`Required scope: ${error.requiredScope}`);
      if (error.hint !== undefined) parts.push(`Hint: ${error.hint}`);
      if (error.requestId !== undefined) parts.push(`Request ID: ${error.requestId}`);
      stderr(`${parts.join("\n")}\n`);
      return error.exitCode;
    }
    const message = error instanceof Error ? error.message : String(error);
    stderr(`${message}\n`);
    return EXIT_CODES.ERROR;
  }
}
