import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import {
  getProfile,
  type OAuthProfileConfig,
  type ProfileConfig,
  readCliConfig,
  withProfileRefreshLock,
  withUpdatedProfile,
  writeCliConfig,
} from "./config";
import { CliError, EXIT_CODES, type ExitCode } from "./errors";
import {
  deriveCodeChallenge,
  escapeHtml,
  generateCodeVerifier,
  generateState,
  safeEqualString,
} from "./pkce";

export const DEFAULT_LOGIN_TIMEOUT_MS = 600_000;
const REFRESH_SKEW_MS = 60_000;

export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export type AuthorizationServerMetadata = Readonly<{
  readonly issuer: string;
  readonly authorizationEndpoint: string;
  readonly tokenEndpoint: string;
  readonly registrationEndpoint: string;
  readonly authorizationResponseIssParameterSupported: boolean;
}>;

export type LoopbackLoginOptions = Readonly<{
  readonly apiUrl: string;
  readonly configPath: string;
  readonly profileName: string;
  readonly scope?: string | undefined;
  readonly noBrowser?: boolean | undefined;
  readonly timeoutMs?: number | undefined;
  readonly fetch?: FetchLike | undefined;
  readonly openBrowser?: ((url: string) => void | Promise<void>) | undefined;
  readonly onAuthorizeUrl?: ((url: string) => void) | undefined;
  readonly now?: (() => number) | undefined;
}>;

export type LoopbackLoginResult = Readonly<{
  readonly profile: string;
  readonly apiUrl: string;
  readonly clientId: string;
  readonly scope: string;
  readonly expiresAt: number;
}>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function readJsonResponse(
  res: Response,
  exitCode: ExitCode,
  context: string,
): Promise<unknown> {
  try {
    return await res.json();
  } catch {
    throw new CliError(exitCode, `${context}: invalid JSON response`);
  }
}

function requiredString(record: Record<string, unknown>, key: string, context: string): string {
  const value = record[key];
  if (typeof value !== "string" || value.trim() === "") {
    throw new CliError(EXIT_CODES.ERROR, `${context}: missing string field "${key}"`);
  }
  return value;
}

function isLoopbackHost(hostname: string): boolean {
  return (
    hostname === "127.0.0.1" ||
    hostname === "localhost" ||
    hostname === "::1" ||
    hostname === "[::1]"
  );
}

function validateOAuthUrl(
  rawUrl: string,
  fieldName: string,
  exitCode: ExitCode = EXIT_CODES.ERROR,
): string {
  const parsed = URL.parse(rawUrl);
  if (parsed === null) {
    throw new CliError(exitCode, `Invalid OAuth URL for ${fieldName}: ${rawUrl}`);
  }
  const allowed =
    parsed.protocol === "https:" ||
    (parsed.protocol === "http:" && isLoopbackHost(parsed.hostname));
  if (!allowed) {
    throw new CliError(
      exitCode,
      `Unsafe OAuth URL scheme or non-loopback HTTP for ${fieldName}: ${rawUrl}`,
    );
  }
  return rawUrl;
}

export function normalizeBaseUrl(apiUrl: string): string {
  const validated = validateOAuthUrl(apiUrl, "apiUrl", EXIT_CODES.USAGE);
  return validated.replace(/\/+$/, "");
}

/** Reads OAuth 2.1 authorization server metadata from `/.well-known/oauth-authorization-server`. */
export async function discoverAuthorizationServer(
  apiUrl: string,
  fetchFn: FetchLike = fetch,
): Promise<AuthorizationServerMetadata> {
  const base = normalizeBaseUrl(apiUrl);
  const res = await fetchFn(`${base}/.well-known/oauth-authorization-server`, {
    headers: { accept: "application/json" },
  });
  if (!res.ok) {
    throw new CliError(
      EXIT_CODES.ERROR,
      `OAuth discovery failed with HTTP ${res.status} at ${base}`,
    );
  }
  const body = await readJsonResponse(res, EXIT_CODES.ERROR, "OAuth discovery");
  if (!isRecord(body)) {
    throw new CliError(EXIT_CODES.ERROR, "OAuth discovery returned a non-object document");
  }
  return {
    issuer: validateOAuthUrl(requiredString(body, "issuer", "OAuth discovery"), "issuer"),
    authorizationEndpoint: validateOAuthUrl(
      requiredString(body, "authorization_endpoint", "OAuth discovery"),
      "authorization_endpoint",
    ),
    tokenEndpoint: validateOAuthUrl(
      requiredString(body, "token_endpoint", "OAuth discovery"),
      "token_endpoint",
    ),
    registrationEndpoint: validateOAuthUrl(
      requiredString(body, "registration_endpoint", "OAuth discovery"),
      "registration_endpoint",
    ),
    authorizationResponseIssParameterSupported:
      body.authorization_response_iss_parameter_supported === true,
  };
}

/** Resolves the platform browser launcher argv without shell metacharacter interpretation. */
export function browserOpenCommand(
  platform: NodeJS.Platform,
  url: string,
): Readonly<{ readonly command: string; readonly args: readonly string[] }> {
  const safeUrl = new URL(validateOAuthUrl(url, "authorization_endpoint")).toString();
  if (platform === "darwin") {
    return { command: "open", args: [safeUrl] };
  }
  if (platform === "win32") {
    return { command: "rundll32.exe", args: ["url.dll,FileProtocolHandler", safeUrl] };
  }
  return { command: "xdg-open", args: [safeUrl] };
}

function defaultOpenBrowser(url: string): Promise<void> {
  const { command, args } = browserOpenCommand(process.platform, url);
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { detached: true, stdio: "ignore" });
    if (child instanceof EventEmitter) {
      child.once("error", reject);
      child.once("spawn", () => {
        child.unref();
        resolve();
      });
      return;
    }
    child.unref();
    resolve();
  });
}

function sendHtml(res: ServerResponse, status: number, title: string, detail: string): void {
  const body = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${escapeHtml(title)}</title></head><body><h1>${escapeHtml(title)}</h1><p>${escapeHtml(detail)}</p></body></html>`;
  res.writeHead(status, {
    "content-type": "text/html; charset=utf-8",
    "cache-control": "no-store",
  });
  res.end(body);
}

type TokenResponse = Readonly<{
  readonly accessToken: string;
  readonly refreshToken: string;
  readonly expiresIn: number;
  readonly scope: string;
}>;

function parseTokenResponse(body: unknown, context: string): TokenResponse {
  if (!isRecord(body)) {
    throw new CliError(EXIT_CODES.AUTH, `${context}: invalid token response`);
  }
  const expiresIn = body.expires_in;
  if (typeof expiresIn !== "number" || !Number.isFinite(expiresIn) || expiresIn <= 0) {
    throw new CliError(EXIT_CODES.AUTH, `${context}: invalid expires_in`);
  }
  return {
    accessToken: requiredString(body, "access_token", context),
    refreshToken: requiredString(body, "refresh_token", context),
    expiresIn,
    scope: requiredString(body, "scope", context),
  };
}

/** Runs RFC 8252 loopback OAuth 2.1 DCR + PKCE S256 login and persists tokens at mode 0600. */
export async function runLoopbackLogin(
  options: LoopbackLoginOptions,
): Promise<LoopbackLoginResult> {
  const fetchFn = options.fetch ?? fetch;
  const now = options.now ?? Date.now;
  const baseUrl = normalizeBaseUrl(options.apiUrl);
  const scope = options.scope?.trim() || "read";
  const timeoutMs = options.timeoutMs ?? DEFAULT_LOGIN_TIMEOUT_MS;
  const metadata = await discoverAuthorizationServer(baseUrl, fetchFn);

  const codeVerifier = generateCodeVerifier();
  const codeChallenge = deriveCodeChallenge(codeVerifier);
  const expectedState = generateState();

  let resolveCallback:
    | ((result: { readonly code: string; readonly res: ServerResponse }) => void)
    | undefined;
  let rejectCallback: ((error: Error) => void) | undefined;
  let settled = false;

  const callbackPromise = new Promise<{ readonly code: string; readonly res: ServerResponse }>(
    (resolve, reject) => {
      resolveCallback = resolve;
      rejectCallback = reject;
    },
  );
  void callbackPromise.catch(() => {});

  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const requestUrl = URL.parse(req.url ?? "/", "http://127.0.0.1");
    if (requestUrl === null || requestUrl.pathname !== "/callback") {
      res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
      res.end("Not found");
      return;
    }
    if (settled) {
      sendHtml(res, 409, "Login already handled", "This callback has already been processed.");
      return;
    }
    const errorParam = requestUrl.searchParams.get("error");
    if (errorParam !== null && errorParam !== "") {
      settled = true;
      const description =
        requestUrl.searchParams.get("error_description") ?? "Authorisation was denied.";
      sendHtml(res, 400, "Sign-in cancelled", `${errorParam}: ${description}`);
      rejectCallback?.(
        new CliError(EXIT_CODES.AUTH, `OAuth login failed: ${errorParam}`, {
          code: errorParam,
          reason: description,
        }),
      );
      return;
    }
    const receivedState = requestUrl.searchParams.get("state");
    if (receivedState === null || !safeEqualString(receivedState, expectedState)) {
      settled = true;
      sendHtml(res, 400, "Sign-in rejected", "The OAuth state parameter did not match.");
      rejectCallback?.(
        new CliError(EXIT_CODES.AUTH, "OAuth state mismatch: login aborted and nothing was stored"),
      );
      return;
    }
    const receivedIss = requestUrl.searchParams.get("iss");
    if (receivedIss !== null && !safeEqualString(receivedIss, metadata.issuer)) {
      settled = true;
      sendHtml(res, 400, "Sign-in rejected", "The OAuth issuer parameter did not match.");
      rejectCallback?.(
        new CliError(
          EXIT_CODES.AUTH,
          "OAuth issuer mismatch: login aborted and nothing was stored",
        ),
      );
      return;
    }
    if (metadata.authorizationResponseIssParameterSupported && receivedIss === null) {
      settled = true;
      sendHtml(res, 400, "Sign-in rejected", "The callback did not include the OAuth issuer.");
      rejectCallback?.(
        new CliError(EXIT_CODES.AUTH, "OAuth callback missing required issuer parameter"),
      );
      return;
    }
    const code = requestUrl.searchParams.get("code");
    if (code === null || code.trim() === "") {
      settled = true;
      sendHtml(res, 400, "Sign-in rejected", "The callback did not include an authorisation code.");
      rejectCallback?.(new CliError(EXIT_CODES.AUTH, "OAuth callback missing authorisation code"));
      return;
    }
    settled = true;
    resolveCallback?.({ code, res });
  });

  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const port = await new Promise<number>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => {
        const addr = server.address();
        if (addr === null || typeof addr === "string") {
          reject(new Error("Could not determine loopback listen port"));
          return;
        }
        resolve(addr.port);
      });
    });

    const redirectUri = `http://127.0.0.1:${port}/callback`;
    const registerRes = await fetchFn(metadata.registrationEndpoint, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({
        client_name: "Nech CLI",
        redirect_uris: [redirectUri],
        token_endpoint_auth_method: "none",
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        scope,
      }),
    });
    if (!registerRes.ok) {
      throw new CliError(
        EXIT_CODES.AUTH,
        `OAuth dynamic client registration failed with HTTP ${registerRes.status}`,
      );
    }
    const registeredBody = await readJsonResponse(
      registerRes,
      EXIT_CODES.AUTH,
      "OAuth registration",
    );
    if (!isRecord(registeredBody)) {
      throw new CliError(EXIT_CODES.AUTH, "OAuth registration returned an invalid response");
    }
    const clientId = requiredString(registeredBody, "client_id", "OAuth registration");

    const authorizeUrl = new URL(metadata.authorizationEndpoint);
    authorizeUrl.searchParams.set("client_id", clientId);
    authorizeUrl.searchParams.set("redirect_uri", redirectUri);
    authorizeUrl.searchParams.set("response_type", "code");
    authorizeUrl.searchParams.set("scope", scope);
    authorizeUrl.searchParams.set("state", expectedState);
    authorizeUrl.searchParams.set("code_challenge", codeChallenge);
    authorizeUrl.searchParams.set("code_challenge_method", "S256");
    authorizeUrl.searchParams.set("resource", baseUrl);

    const authorizeUrlString = authorizeUrl.toString();
    options.onAuthorizeUrl?.(authorizeUrlString);
    const openerPromise =
      options.noBrowser === true
        ? Promise.resolve()
        : Promise.resolve()
            .then(() => (options.openBrowser ?? defaultOpenBrowser)(authorizeUrlString))
            .catch((err: unknown) => {
              if (!settled) {
                settled = true;
                const cliErr =
                  err instanceof CliError
                    ? err
                    : new CliError(
                        EXIT_CODES.AUTH,
                        `Failed to open browser: ${err instanceof Error ? err.message : String(err)}`,
                      );
                rejectCallback?.(cliErr);
              }
            });

    timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        rejectCallback?.(
          new CliError(
            EXIT_CODES.AUTH,
            `OAuth login timed out after ${Math.round(timeoutMs / 1000)}s`,
          ),
        );
      }
    }, timeoutMs);

    const { code, res } = await callbackPromise;
    const tokenParams = new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: redirectUri,
      client_id: clientId,
      code_verifier: codeVerifier,
    });
    const tokenRes = await fetchFn(metadata.tokenEndpoint, {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        accept: "application/json",
      },
      body: tokenParams.toString(),
    });
    if (!tokenRes.ok) {
      sendHtml(res, 502, "Sign-in failed", "Could not exchange the authorisation code for tokens.");
      throw new CliError(
        EXIT_CODES.AUTH,
        `OAuth token exchange failed with HTTP ${tokenRes.status}`,
      );
    }
    let tokens: TokenResponse;
    try {
      tokens = parseTokenResponse(
        await readJsonResponse(tokenRes, EXIT_CODES.AUTH, "OAuth token exchange"),
        "OAuth token exchange",
      );
    } catch (err) {
      sendHtml(res, 502, "Sign-in failed", "The token endpoint returned an invalid response.");
      throw err;
    }
    const expiresAt = now() + tokens.expiresIn * 1000;

    const existing = readCliConfig(options.configPath);
    const profile: OAuthProfileConfig = {
      apiUrl: baseUrl,
      authKind: "oauth",
      clientId,
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
      expiresAt,
      scope: tokens.scope,
      tokenEndpoint: metadata.tokenEndpoint,
    };
    writeCliConfig(
      options.configPath,
      withUpdatedProfile(existing, options.profileName, profile, true),
    );
    sendHtml(res, 200, "Signed in to Nech", "You can close this tab and return to your terminal.");
    await openerPromise;
    return {
      profile: options.profileName,
      apiUrl: baseUrl,
      clientId,
      scope: tokens.scope,
      expiresAt,
    };
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
  }
}

/** Returns a fresh bearer token for the active profile, refreshing OAuth tokens before expiry. */
export async function ensureValidBearerToken(deps: {
  readonly profile: ProfileConfig;
  readonly profileName: string;
  readonly configPath: string;
  readonly fetch?: FetchLike | undefined;
  readonly now?: (() => number) | undefined;
}): Promise<string> {
  if (deps.profile.authKind === "api_key") {
    return deps.profile.apiKey;
  }
  const now = deps.now ?? Date.now;
  if (deps.profile.expiresAt - now() > REFRESH_SKEW_MS) {
    return deps.profile.accessToken;
  }
  const fallbackProfile = deps.profile;
  return withProfileRefreshLock(deps.configPath, deps.profileName, async () => {
    const latestConfig = readCliConfig(deps.configPath);
    const latestProfile = getProfile(latestConfig, deps.profileName);
    const activeProfile = latestProfile?.authKind === "oauth" ? latestProfile : fallbackProfile;
    if (activeProfile.expiresAt - now() > REFRESH_SKEW_MS) {
      return activeProfile.accessToken;
    }
    const fetchFn = deps.fetch ?? fetch;
    const tokenEndpoint = validateOAuthUrl(
      activeProfile.tokenEndpoint ?? `${normalizeBaseUrl(activeProfile.apiUrl)}/oauth/token`,
      "token_endpoint",
      EXIT_CODES.AUTH,
    );
    const params = new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: activeProfile.refreshToken,
      client_id: activeProfile.clientId,
    });
    let res: Response;
    try {
      res = await fetchFn(tokenEndpoint, {
        method: "POST",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          accept: "application/json",
        },
        body: params.toString(),
      });
    } catch {
      throw new CliError(
        EXIT_CODES.AUTH,
        "Failed to refresh OAuth session; run `nech auth login` to sign in again",
      );
    }
    if (!res.ok) {
      throw new CliError(
        EXIT_CODES.AUTH,
        "OAuth session expired and refresh failed; run `nech auth login` to sign in again",
      );
    }
    const tokens = parseTokenResponse(
      await readJsonResponse(res, EXIT_CODES.AUTH, "OAuth refresh"),
      "OAuth refresh",
    );
    const updated: OAuthProfileConfig = {
      ...activeProfile,
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
      expiresAt: now() + tokens.expiresIn * 1000,
      scope: tokens.scope,
    };
    writeCliConfig(deps.configPath, withUpdatedProfile(latestConfig, deps.profileName, updated));
    return updated.accessToken;
  });
}
