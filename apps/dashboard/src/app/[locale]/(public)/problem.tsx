export type SignInProblem =
  | "invalid_email"
  | "invalid_code"
  | "invalid_link"
  | "provider_failed"
  | "unavailable";

export const PROBLEM_TEXT = {
  invalid_email: "Enter a valid email address.",
  invalid_code: "That code did not work. Check it, or ask for a new one.",
  invalid_link: "This link has expired or has already been used. Ask for a new code.",
  provider_failed: "That sign-in did not finish. Try again.",
  unavailable: "Sign-in is not available right now. Try again in a few minutes.",
} satisfies Record<SignInProblem, string>;

export const FORM_PROBLEM_ID = "form-problem";

export function Problem({
  problem,
  id,
}: {
  readonly problem: SignInProblem | null;
  readonly id: string;
}) {
  return problem === null ? null : (
    <p id={id} role="alert">
      {PROBLEM_TEXT[problem]}
    </p>
  );
}

export function fieldProblem(shown: SignInProblem | null, ofField: SignInProblem) {
  return shown === ofField
    ? { "aria-invalid": true, "aria-describedby": FORM_PROBLEM_ID }
    : { "aria-invalid": false };
}
