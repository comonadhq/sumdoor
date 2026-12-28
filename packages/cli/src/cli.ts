import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline/promises";

import { Command, CommanderError, Option } from "commander";

import { ensureValidBearerToken, type FetchLike, normalizeBaseUrl, runLoopbackLogin } from "./auth";
import { CLI_COMMANDS, type CliCommandEntry } from "./commands";
import {
  DEFAULT_API_URL,
  getProfile,
  isReservedObjectKey,
  readCliConfig,
  resolveConfigPath,
  resolveProfileName,
  updateCliConfigProfile,
} from "./config";
import { DOOR_USAGE, type DoorFlag, type DoorUsage, GROUP_DESCRIPTIONS, kebab } from "./door-usage";
import { CliError, EXIT_CODES, type ExitCode } from "./errors";
import { type CliCommandEvent, requestRestDoor } from "./http";
import { integerOption } from "./integer-flag";
import { formatOutput, printableIndentedLines, resolveOutputMode } from "./output";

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

function optionsOf(command: Command, { flag, description, takes }: DoorFlag): readonly Option[] {
  switch (takes) {
    case "text":
      return [new Option(`--${flag} <value>`, description)];
    case "text_list":
      return [
        new Option(`--${flag} <value>`, description).argParser(
          (value: string, earlier: readonly string[] | undefined) => [...(earlier ?? []), value],
        ),
      ];
    case "integer":
      return [integerOption(command, `--${flag} <value>`, description)];
    case "boolean":
      return [new Option(`--${flag} <value>`, description).choices(["true", "false"])];
    case "text_or_null":
      return [
        new Option(`--${flag} <value>`, description),
        new Option(`--no-${flag}`, `Clear --${flag}`),
      ];
    default: {
      const unknownKind: never = takes;
      return unknownKind;
    }
  }
}

function flagValue({ takes, parse }: DoorFlag, value: unknown): unknown {
  if (parse && typeof value === "string") return parse(value);
  if (value === false) return null;
  if (takes === "boolean") return value === "true";
  return value;
}

function flagInput(
  flags: readonly DoorFlag[],
  opts: Record<string, unknown>,
  fromStdin: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  const input: Record<string, unknown> = { ...fromStdin };
  for (const flag of flags) {
    const value = opts[new Option(`--${flag.flag}`).attributeName()];
    if (value === undefined) continue;
    if (flag.within === undefined) {
      input[flag.field] = flagValue(flag, value);
      continue;
    }
    const group = input[flag.within];
    input[flag.within] = {
      ...(isRecord(group) ? group : {}),
      [flag.field]: flagValue(flag, value),
    };
  }
  return input;
}

function queryOf(fields: Readonly<Record<string, unknown>>): string {
  const query = new URLSearchParams();
  for (const [field, value] of Object.entries(fields)) {
    for (const item of Array.isArray(value) ? value : [value]) {
      query.append(field, typeof item === "string" ? item : JSON.stringify(item));
    }
  }
  return query.size === 0 ? "" : `?${query}`;
}

const PATH_FIELD = /\{([^}]+)\}/g;
const BARE_POST_OPERATIONS = new Set(["activities.undo", "imports.confirm", "imports.undo"]);

function doorRequest(door: CliCommandEntry, input: Readonly<Record<string, unknown>>) {
  const body = { ...input };
  const path = door.path.replace(PATH_FIELD, (_match, field: string) => {
    const value = body[field];
    delete body[field];
    if (typeof value !== "string" || value.trim() === "") {
      throw new CliError(EXIT_CODES.USAGE, `Provide --${field}`);
    }
    return encodeURIComponent(value);
  });
  if (door.method === "GET") return { path: `${path}${queryOf(body)}` };
  const pair = door.exactlyOneOf;
  if (pair && Object.hasOwn(body, pair[0]) === Object.hasOwn(body, pair[1])) {
    throw new CliError(
      EXIT_CODES.USAGE,
      `Provide exactly one of --${kebab(pair[0])} and --${kebab(pair[1])}`,
    );
  }
  const isBare = Object.keys(body).length === 0;
  if (isBare && door.method === "DELETE") return { path };
  if (isBare && BARE_POST_OPERATIONS.has(door.operationId)) return { path, body };
  if (isBare) {
    throw new CliError(
      EXIT_CODES.USAGE,
      "Provide at least one field flag or pass JSON with --stdin",
    );
  }
  return { path, body };
}

// Source: B12 Open question 29; NOTICE.md §2.3.
const ECB_NOTICE = [
  "Source: European Central Bank (ECB) euro foreign exchange reference rates",
  "A rate that does not start from EUR is calculated from these euro rates",
];

/** Builds the commander CLI program with all global flags, auth commands, and one command per Door. */
export function createCliProgram(io: CliRuntimeIo = {}): Command {
  const stdout = io.stdout ?? ((text: string) => process.stdout.write(text));
  const stderr = io.stderr ?? ((text: string) => process.stderr.write(text));
  const env = io.env ?? process.env;
  const isTTY = io.isTTY ?? process.stdout.isTTY;
  const readStdin = io.readStdin ?? readProcessStdin;
  const askToConfirm =
    io.confirmPrompt ?? (isTTY === true ? promptTerminalConfirm : async () => false);
  const confirmPrompt = (effect: string) => askToConfirm(printableIndentedLines(effect));
  const configPath = resolveConfigPath(env);

  const print = (data: unknown, globals: GlobalOptions) => {
    const mode = resolveOutputMode(globals, isTTY);
    stdout(formatOutput(data, mode, isTTY));
  };

  const resolveApiUrl = (globals: GlobalOptions, fallback?: string): string => {
    const chosen =
      globals.apiUrl?.trim() || env.SUMDOOR_API_URL?.trim() || fallback || DEFAULT_API_URL;
    return normalizeBaseUrl(chosen);
  };

  const resolveAuthenticated = async (globals: GlobalOptions) => {
    const config = readCliConfig(configPath);
    const profileName = resolveProfileName(config, globals.profile);
    const profile = getProfile(config, profileName);
    if (profile === undefined) {
      throw new CliError(
        EXIT_CODES.AUTH,
        `Profile "${profileName}" is not signed in. Run \`sumdoor auth login\` or \`sumdoor auth token --token-stdin\`.`,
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

  const readStdinObject = async (): Promise<Record<string, unknown>> => {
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
    const reserved = Object.keys(parsed).find(isReservedObjectKey);
    if (reserved !== undefined) {
      throw new CliError(
        EXIT_CODES.USAGE,
        `Input from --stdin contains reserved key "${reserved}"`,
      );
    }
    return { ...parsed };
  };

  const program = new Command();
  program
    .name("sumdoor")
    .description("Command-line interface for Sumdoor")
    .version(CLI_VERSION)
    .option("--json", "Output JSON (default when stdout is piped)")
    .option("--table", "Output formatted table")
    .option("--agent", "Agent mode (JSON output, no prompts, no spinners)")
    .option("--profile <name>", "Named profile from ~/.config/sumdoor/config.json")
    .option("--yes", "Approve confirmation requests automatically")
    .option("--dry-run", "Preview mutations without applying changes")
    .option("--stdin", "Read structured command input JSON from stdin")
    .option("--api-url <url>", "Override Sumdoor API base URL")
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

  const auth = program.command("auth").description("Authenticate the CLI against Sumdoor");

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
            "Interactive OAuth login cannot run in --agent mode. Use `sumdoor auth token --token-stdin` instead.",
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
        if (!rawToken.startsWith("sumdoor_pat_")) {
          throw new CliError(EXIT_CODES.USAGE, "API key must begin with sumdoor_pat_");
        }
        const config = readCliConfig(configPath);
        const profileName = resolveProfileName(config, globals.profile);
        const apiUrl = resolveApiUrl(globals, getProfile(config, profileName)?.apiUrl);
        await updateCliConfigProfile(
          configPath,
          profileName,
          { apiUrl, authKind: "api_key", apiKey: rawToken },
          true,
        );
        print({ profile: profileName, apiUrl, authKind: "api_key", stored: true }, globals);
      });
    });

  auth
    .command("whoami")
    .description("Show the authenticated Sumdoor profile")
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

  const profileCmd = program.command("profile").description("Read and update your Sumdoor profile");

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
        const payload = globals.stdin === true ? await readStdinObject() : {};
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
        const canSwitch = payload.baseCurrency !== undefined;
        const { token, apiUrl } =
          globals.dryRun === true && !canSwitch
            ? { token: "", apiUrl: resolveApiUrl(globals) }
            : await resolveAuthenticated(globals);
        const data = await requestRestDoor({
          apiUrl,
          method: "PATCH",
          path: "/profile",
          token,
          body: payload,
          confirm: canSwitch ? "conditional" : false,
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

  const fxCmd = program.command("fx").description("Read FX rates and convert amounts");

  const readFxDoor =
    (commandName: string, path: string, fields: readonly string[]) =>
    async (localOpts: Record<string, unknown>, cmd: Command) => {
      await trackCommand(commandName, async (onCommandEvent) => {
        const globals = readGlobalOptions(cmd);
        const query = new URLSearchParams();
        for (const field of fields) {
          const value = localOpts[field];
          if (typeof value === "string" || typeof value === "number")
            query.append(field, String(value));
        }
        const { token, apiUrl } = await resolveAuthenticated(globals);
        const data = await requestRestDoor({
          apiUrl,
          method: "GET",
          path: `${path}?${query}`,
          token,
          fetch: io.fetch,
          commandName,
          onCommandEvent,
        });
        print(data, globals);
        const givesRate = isRecord(data) && data.state === "ready";
        if (givesRate && resolveOutputMode(globals, isTTY) === "table") {
          stdout(`\n${ECB_NOTICE.join("\n")}\n`);
        }
      });
    };

  fxCmd
    .command("rates-get")
    .description(`Read how many units of --quote one unit of --base buys. ${ECB_NOTICE.join(". ")}`)
    .requiredOption("--base <code>", "ISO 4217 code of the currency to price")
    .requiredOption("--quote <code>", "ISO 4217 code of the currency of the rate")
    .option("--date <date>", "Day of the rate as YYYY-MM-DD (default: today)")
    .action(readFxDoor("fx rates-get", "/fx/rates", ["base", "quote", "date"]));

  const convert = fxCmd
    .command("rates-convert")
    .description(`Convert an amount into another currency. ${ECB_NOTICE.join(". ")}`);
  convert
    .addOption(
      integerOption(
        convert,
        "--amount-minor <integer>",
        "Amount in minor units of --currency",
      ).makeOptionMandatory(),
    )
    .requiredOption("--currency <code>", "ISO 4217 code of the amount")
    .requiredOption("--to <code>", "ISO 4217 code to convert into")
    .option("--date <date>", "Day of the rate as YYYY-MM-DD (default: today)")
    .action(
      readFxDoor("fx rates-convert", "/fx/convert", ["amountMinor", "currency", "to", "date"]),
    );

  const registerDoor = (door: CliCommandEntry, usage: DoorUsage) => {
    const [noun = "", verb = ""] = door.command.split(" ");
    let group = program.commands.find((command) => command.name() === noun);
    if (group === undefined) {
      group = program.command(noun).description(GROUP_DESCRIPTIONS.get(noun) ?? "");
      if (noun === "tx") group.alias("transactions");
    }
    const help = [usage.description];
    if (noun === "merchants") {
      help.push(`Requires ${door.scope}.`);
      if (door.scope === "merchants.admin") help.push("Use a Platform Admin session at AAL2.");
      if (door.confirm) help.push("Preview with --dry-run and confirm with --yes.");
    }
    const command = group.command(verb).description(help.join(" "));
    for (const flag of usage.flags) {
      for (const option of optionsOf(command, flag)) command.addOption(option);
    }
    command.action(async (localOpts: Record<string, unknown>, cmd: Command) => {
      await trackCommand(door.command, async (onCommandEvent) => {
        const globals = readGlobalOptions(cmd);
        const fromStdin = globals.stdin === true ? await readStdinObject() : {};
        const input = flagInput(usage.flags, localOpts, fromStdin);
        if (globals.dryRun && door.command.startsWith("import ") && "file" in input)
          input.file = "[redacted]";
        const request = doorRequest(door, input);
        const staysOffline = globals.dryRun === true && door.method !== "GET" && !door.confirm;
        const { token, apiUrl } = staysOffline
          ? { token: "", apiUrl: resolveApiUrl(globals) }
          : await resolveAuthenticated(globals);
        const data = await requestRestDoor({
          apiUrl,
          method: door.method,
          ...request,
          token,
          confirm: door.confirm,
          yes: globals.yes,
          dryRun: globals.dryRun,
          agent: globals.agent,
          confirmPrompt,
          fetch: io.fetch,
          commandName: door.command,
          onCommandEvent,
        });
        print(data, globals);
      });
    });
  };

  for (const door of CLI_COMMANDS) {
    const usage = DOOR_USAGE.get(door.operationId);
    if (usage !== undefined) registerDoor(door, usage);
  }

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
      const { json, agent } = readGlobalOptions(program);
      if (error.code === "RATE_LIMITED" && (json || agent)) {
        const { message, code, reason, retryAfterSeconds, requestId } = error;
        stderr(
          JSON.stringify({ error: message, code, reason, retryAfterSeconds, requestId }) + "\n",
        );
        return error.exitCode;
      }
      const parts = [error.message];
      if (error.code === "RATE_LIMITED") parts.push(error.code);
      if (error.retryAfterSeconds !== undefined)
        parts.push(`Retry-After: ${error.retryAfterSeconds}`);
      if (error.reason !== undefined) parts.push(`Reason: ${error.reason}`);
      if (error.requiredScope !== undefined) parts.push(`Required scope: ${error.requiredScope}`);
      if (error.hint !== undefined) parts.push(`Hint: ${error.hint}`);
      if (error.requestId !== undefined) parts.push(`Request ID: ${error.requestId}`);
      stderr(`${parts.map(printableIndentedLines).join("\n")}\n`);
      return error.exitCode;
    }
    const message = error instanceof Error ? error.message : String(error);
    stderr(`${printableIndentedLines(message)}\n`);
    return EXIT_CODES.ERROR;
  }
}
