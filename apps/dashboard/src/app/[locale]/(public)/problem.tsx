import { enGB, type MessageKey } from "@nech/i18n";
import { useTranslations } from "next-intl";

export type SignInProblem =
  | "invalid_email"
  | "invalid_code"
  | "invalid_link"
  | "provider_failed"
  | "unavailable";

export const PROBLEM_KEYS = {
  invalid_email: "auth.problems.invalidEmail",
  invalid_code: "auth.problems.invalidCode",
  invalid_link: "auth.problems.invalidLink",
  provider_failed: "auth.problems.providerFailed",
  unavailable: "auth.problems.unavailable",
} as const satisfies Record<SignInProblem, MessageKey>;

export const PROBLEM_TEXT = {
  invalid_email: enGB.auth.problems.invalidEmail,
  invalid_code: enGB.auth.problems.invalidCode,
  invalid_link: enGB.auth.problems.invalidLink,
  provider_failed: enGB.auth.problems.providerFailed,
  unavailable: enGB.auth.problems.unavailable,
} as const satisfies Record<SignInProblem, string>;

export const FORM_PROBLEM_ID = "form-problem";

export function Problem({
  problem,
  id,
}: {
  readonly problem: SignInProblem | null;
  readonly id: string;
}) {
  const t = useTranslations();
  return problem === null ? null : (
    <p id={id} role="alert" className="text-xs font-medium text-danger-ink">
      {t(PROBLEM_KEYS[problem])}
    </p>
  );
}

export function fieldProblem(shown: SignInProblem | null, ofField: SignInProblem) {
  return shown === ofField
    ? { "aria-invalid": true, "aria-describedby": FORM_PROBLEM_ID }
    : { "aria-invalid": false };
}
