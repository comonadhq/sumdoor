import { randomUUID } from "node:crypto";

import { type FetchLike, normalizeBaseUrl } from "./auth";
import type { CliCommandEntry } from "./commands";
import { CliError, cliErrorFromApiFailure, EXIT_CODES } from "./errors";

export type CliCommandEvent = Readonly<{
  readonly event: "CLI Command";
  readonly command: string;
  readonly requestId: string;
  readonly exitCode: number;
}>;

export type RestRequestOptions = Readonly<{
  readonly apiUrl: string;
  readonly readOnly?: boolean | undefined;
  readonly method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
  readonly path: string;
  readonly token: string;
  readonly body?: unknown;
  readonly yes?: boolean | undefined;
  readonly dryRun?: boolean | undefined;
  readonly confirm?: CliCommandEntry["confirm"];
  readonly agent?: boolean | undefined;
  readonly confirmPrompt?: ((effect: string) => Promise<boolean>) | undefined;
  readonly fetch?: FetchLike | undefined;
  readonly commandName?: string | undefined;
  readonly onCommandEvent?: ((event: CliCommandEvent) => void) | undefined;
}>;

export function isMutation(request: Pick<RestRequestOptions, "method" | "readOnly">) {
  return request.method !== "GET" && !request.readOnly;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function parseJsonSafe(res: Response): Promise<unknown> {
  const text = await res.text();
  if (text.trim() === "") return null;
  try {
    return JSON.parse(text);
  } catch {
    return { error: text };
  }
}

/** Calls a Sumdoor REST `/v1` Door with bearer auth, confirm-token replay, and typed error mapping. */
export async function requestRestDoor(options: RestRequestOptions): Promise<unknown> {
  const requestId = randomUUID();
  const fetchFn = options.fetch ?? fetch;
  const emit = (exitCode: number) => {
    if (options.commandName !== undefined) {
      options.onCommandEvent?.({
        event: "CLI Command",
        command: options.commandName,
        requestId,
        exitCode,
      });
    }
  };
  let base: string;
  try {
    base = normalizeBaseUrl(options.apiUrl);
  } catch (error) {
    const code = error instanceof CliError ? error.exitCode : EXIT_CODES.ERROR;
    emit(code);
    throw error;
  }
  const url = `${base}/v1${options.path}`;

  const isPreview = options.dryRun === true && isMutation(options);
  const preview = {
    dryRun: true,
    method: options.method,
    path: `/v1${options.path}`,
    ...(options.body !== undefined ? { body: options.body } : {}),
  };
  if (isPreview && !options.confirm) {
    emit(EXIT_CODES.OK);
    return preview;
  }

  const conditionalPreview = isPreview && options.confirm === "conditional";
  let bodyToSend = options.body;
  if (conditionalPreview) {
    if (!isRecord(bodyToSend)) {
      emit(EXIT_CODES.USAGE);
      throw new CliError(EXIT_CODES.USAGE, "A conditional preview needs a JSON object");
    }
    bodyToSend = { ...bodyToSend, dryRun: true };
  }

  const send = async (confirmToken?: string): Promise<Response> => {
    const headers: Record<string, string> = {
      authorization: `Bearer ${options.token}`,
      accept: "application/json",
      "x-request-id": requestId,
      "sumdoor-door": "cli",
      ...(options.body !== undefined ? { "content-type": "application/json" } : {}),
      ...(confirmToken !== undefined ? { "sumdoor-confirm-token": confirmToken } : {}),
    };
    return fetchFn(url, {
      method: options.method,
      headers,
      ...(options.body !== undefined ? { body: JSON.stringify(bodyToSend) } : {}),
    });
  };

  try {
    let res = await send();
    if (conditionalPreview && res.ok) {
      emit(EXIT_CODES.OK);
      return preview;
    }
    if (isPreview && res.ok) {
      throw new CliError(
        EXIT_CODES.ERROR,
        "The API made this change and asked for no confirmation",
        { requestId },
      );
    }
    if (res.status === 412) {
      const payload = await parseJsonSafe(res);
      const token = res.headers.get("sumdoor-confirm-token");
      const effect =
        isRecord(payload) && typeof payload.reason === "string"
          ? payload.reason
          : "This action requires confirmation.";
      if (token === null || token.trim() === "") {
        throw cliErrorFromApiFailure(res.status, payload);
      }
      if (isPreview) {
        emit(EXIT_CODES.OK);
        return { ...preview, effect };
      }
      let approved = options.yes === true;
      if (!approved) {
        if (options.agent === true || options.confirmPrompt === undefined) {
          throw new CliError(EXIT_CODES.DECLINED, effect, {
            code: "CONFIRM_REQUIRED",
            reason: effect,
            requestId,
          });
        }
        approved = await options.confirmPrompt(effect);
      }
      if (!approved) {
        throw new CliError(EXIT_CODES.DECLINED, "Confirmation declined", {
          code: "CONFIRM_REQUIRED",
          reason: effect,
          requestId,
        });
      }
      res = await send(token);
    }

    const body = await parseJsonSafe(res);
    if (!res.ok) {
      throw cliErrorFromApiFailure(res.status, body, res.headers.get("Retry-After"));
    }
    emit(EXIT_CODES.OK);
    return body;
  } catch (error) {
    const code = error instanceof CliError ? error.exitCode : EXIT_CODES.ERROR;
    emit(code);
    throw error;
  }
}
