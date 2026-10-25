export type SignInProblem =
  | "invalid_email"
  | "invalid_code"
  | "invalid_link"
  | "provider_failed"
  | "unavailable";

const PROBLEM_TEXT = {
  invalid_email: "Enter a valid email address.",
  invalid_code: "That code did not work. Check it, or ask for a new one.",
  invalid_link: "This link has expired or has already been used. Ask for a new code.",
  provider_failed: "That sign-in did not finish. Try again.",
  unavailable: "Sign-in is not available right now. Try again in a few minutes.",
} satisfies Record<SignInProblem, string>;

export function Problem({ problem }: { readonly problem: SignInProblem | null }) {
  return problem === null ? null : <p role="alert">{PROBLEM_TEXT[problem]}</p>;
}
