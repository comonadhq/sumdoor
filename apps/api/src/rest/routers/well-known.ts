import { Hono } from "hono";

import { GRANTABLE_OAUTH_SCOPES } from "../../services/access/oauth";

// Source: ADR 0011 D3; RFC 8414; RFC 9728; B05 Open question 2 (no CIMD key until B33).
export function bearerChallenge(serverUrl: string, scope: string): string {
  const base = serverUrl.replace(/\/+$/, "");
  return `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource", scope="${scope}"`;
}

export function wellKnownRouter(deps: { readonly serverUrl: string; readonly appUrl: string }) {
  const apiBase = deps.serverUrl.replace(/\/+$/, "");
  const appBase = deps.appUrl.replace(/\/+$/, "");

  const authorizationServerMetadata = {
    issuer: apiBase,
    authorization_endpoint: `${appBase}/oauth/authorize`,
    token_endpoint: `${apiBase}/oauth/token`,
    registration_endpoint: `${apiBase}/oauth/register`,
    revocation_endpoint: `${apiBase}/oauth/revoke`,
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    token_endpoint_auth_methods_supported: ["none"],
    code_challenge_methods_supported: ["S256"],
    scopes_supported: [...GRANTABLE_OAUTH_SCOPES],
    authorization_response_iss_parameter_supported: true,
  } as const;

  const protectedResourceMetadata = {
    resource: apiBase,
    authorization_servers: [apiBase],
    bearer_methods_supported: ["header"],
    scopes_supported: [...GRANTABLE_OAUTH_SCOPES],
  } as const;

  return new Hono()
    .get("/.well-known/oauth-authorization-server", (c) => c.json(authorizationServerMetadata))
    .get("/.well-known/oauth-protected-resource", (c) => c.json(protectedResourceMetadata));
}
