import { z } from "zod";

export const AUTHORIZATION_PREVIEW = z.object({
  client: z.object({
    clientId: z.string().min(1),
    name: z.string().min(1),
    redirectUri: z.string().min(1),
  }),
  requestedScopes: z.array(z.string().min(1)).min(1),
  state: z.string().min(1),
  codeChallenge: z.string().min(1),
  codeChallengeMethod: z.literal("S256"),
  resource: z.string().nullable(),
});

export type AuthorizationPreview = z.output<typeof AUTHORIZATION_PREVIEW>;

export type ScopeOption = {
  readonly id: string;
  readonly label: string;
  readonly description: string;
  readonly defaultSelected: boolean;
};

const AUTHORIZE_QUERY_KEYS = [
  "client_id",
  "redirect_uri",
  "response_type",
  "scope",
  "state",
  "code_challenge",
  "code_challenge_method",
  "resource",
] as const;

const CLAUDE_CALLBACK_PATH = "/api/mcp/auth_callback";
const CHATGPT_PLATFORM_PATH = "/connector_platform_oauth_redirect";
const CHATGPT_OAUTH_PATH = /^\/connector\/oauth\/[A-Za-z0-9._~/-]+$/;
const LOOPBACK_CALLBACK_PATH = "/callback";

function describeGranularScope(scope: string): {
  readonly label: string;
  readonly description: string;
} {
  const [resource = scope, action = "read"] = scope.split(".");
  const resourceTitle = resource.charAt(0).toUpperCase() + resource.slice(1);
  if (action === "write") {
    return {
      label: `Modify ${resourceTitle}`,
      description: `Create, update, or remove ${resource} records in your Space.`,
    };
  }
  return {
    label: `Read ${resourceTitle}`,
    description: `View ${resource} data in your Space.`,
  };
}

// Source: ADR 0011 D4 (consent page pre-selects read).
export function buildScopeOptions(requestedScopes: readonly string[]): ScopeOption[] {
  const unique = [...new Set(requestedScopes)];
  if (unique.includes("all")) {
    return [
      {
        id: "read",
        label: "Read access",
        description: "View your Space data without making changes.",
        defaultSelected: true,
      },
      {
        id: "all",
        label: "Read and write access",
        description: "View and modify records in your Space.",
        defaultSelected: false,
      },
    ];
  }
  return unique.map((scope) => {
    if (scope === "read") {
      return {
        id: "read",
        label: "Read access",
        description: "View your Space data without making changes.",
        defaultSelected: true,
      };
    }
    const { label, description } = describeGranularScope(scope);
    return {
      id: scope,
      label,
      description,
      defaultSelected: scope.endsWith(".read"),
    };
  });
}

export function initialSelectedScopes(options: readonly ScopeOption[]): string[] {
  return options.filter((option) => option.defaultSelected).map((option) => option.id);
}

export function hostOf(uri: string): string | null {
  const parsed = URL.parse(uri);
  return parsed === null ? null : parsed.host;
}

function isAllowlistedOriginAndPath(uri: string, allowQuery: boolean): boolean {
  const pathPart = allowQuery ? (uri.split("?", 1)[0] ?? uri) : uri;
  if (
    uri !== uri.trim() ||
    /[\r\n\t]/.test(uri) ||
    uri.includes("#") ||
    pathPart.includes("..") ||
    pathPart.includes("\\") ||
    /%2e/i.test(pathPart) ||
    (!allowQuery && uri.includes("?"))
  ) {
    return false;
  }
  const parsed = URL.parse(uri);
  if (
    parsed === null ||
    parsed.hash !== "" ||
    parsed.username !== "" ||
    parsed.password !== "" ||
    (!allowQuery && parsed.search !== "")
  ) {
    return false;
  }
  if (
    parsed.protocol === "http:" &&
    parsed.hostname === "127.0.0.1" &&
    parsed.pathname === LOOPBACK_CALLBACK_PATH &&
    parsed.port !== ""
  ) {
    const port = Number(parsed.port);
    return Number.isInteger(port) && port >= 1 && port <= 65_535;
  }
  if (parsed.protocol !== "https:" || parsed.port !== "") return false;
  if (parsed.hostname === "claude.ai" && parsed.pathname === CLAUDE_CALLBACK_PATH) return true;
  if (parsed.hostname === "chatgpt.com") {
    if (parsed.pathname === CHATGPT_PLATFORM_PATH) return true;
    if (CHATGPT_OAUTH_PATH.test(parsed.pathname) && !parsed.pathname.includes("//")) return true;
  }
  return false;
}

export function isValidRedirectUri(uri: string): boolean {
  return isAllowlistedOriginAndPath(uri, false);
}

export function isValidRedirectTarget(uri: string): boolean {
  return isAllowlistedOriginAndPath(uri, true);
}

export function matchesSubmittedRedirect(targetUrl: string, submittedRedirectUri: string): boolean {
  const target = URL.parse(targetUrl);
  const submitted = URL.parse(submittedRedirectUri);
  if (target === null || submitted === null) return false;
  return target.origin === submitted.origin && target.pathname === submitted.pathname;
}

export function parseAuthorizeSearchParams(
  raw: Readonly<Record<string, string | string[] | undefined>>,
): URLSearchParams {
  const params = new URLSearchParams();
  for (const key of AUTHORIZE_QUERY_KEYS) {
    const value = raw[key];
    if (typeof value === "string" && value !== "") {
      params.set(key, value);
    }
  }
  return params;
}
