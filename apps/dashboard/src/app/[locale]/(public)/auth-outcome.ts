export type AuthOutcome = "ok" | "refused" | "unavailable";

export type AuthAnswer = {
  readonly name: string;
  readonly status: number | undefined;
  readonly code: string | undefined;
};

export function authOutcome(error: AuthAnswer | null): AuthOutcome {
  if (error === null) return "ok";
  const { name, status, code } = error;
  const isClientStatus = status !== undefined && status >= 400 && status < 500;
  const isAnswerWithNoGoTrueCode = name === "AuthApiError" && code === undefined;
  return isClientStatus && !isAnswerWithNoGoTrueCode ? "refused" : "unavailable";
}
