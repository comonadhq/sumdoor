import { createMiddleware } from "hono/factory";
import type { RequestIdVariables } from "hono/request-id";

import { refusal } from "../../api/errors";
import type { PrincipalResolver, SpacePrincipal } from "../../api/resolve-principal";
import { bearerChallenge } from "../routers/well-known";

export type AuthVariables = RequestIdVariables & { principal: SpacePrincipal | null };

const BEARER = /^bearer (\S+)$/i;

export type ChallengeOptions = {
  readonly serverUrl: string;
  readonly defaultScope?: string;
};

export function bearerAuth(resolve: PrincipalResolver, challenge?: ChallengeOptions) {
  return createMiddleware<{ Variables: AuthVariables }>(async (c, next) => {
    const header = c.req.header("authorization");
    const token = header === undefined ? undefined : BEARER.exec(header)?.[1];
    const principal = token === undefined ? null : await resolve(token);
    if (header !== undefined && principal === null) {
      const { status, body } = refusal({ code: "UNAUTHORIZED" }, c.get("requestId"));
      if (challenge !== undefined) {
        c.header(
          "WWW-Authenticate",
          bearerChallenge(challenge.serverUrl, challenge.defaultScope ?? "read"),
        );
      }
      return c.json(body, status);
    }
    c.set("principal", principal);
    await next();
  });
}
