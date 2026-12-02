"use client";

import { Button } from "@sumdoor/ui/components/button";
import { Input } from "@sumdoor/ui/components/input";
import { Label } from "@sumdoor/ui/components/label";
import { useTranslations } from "next-intl";
import { useActionState } from "react";

import { fieldProblem, FORM_PROBLEM_ID, Problem } from "../problem";
import { type LoginState, requestCode } from "./actions";

const START: LoginState = { email: "", problem: null };

export function LoginForm({ next }: { readonly next: string }) {
  const [state, action, isPending] = useActionState(requestCode, START);
  const t = useTranslations("auth");
  return (
    <form
      className="grid gap-3"
      action={action}
      onSubmit={(event) => {
        if (isPending) event.preventDefault();
      }}
    >
      <div className="grid gap-1.5">
        <Label htmlFor="email">{t("emailField")}</Label>
        <Input
          id="email"
          name="email"
          type="email"
          autoComplete="email"
          required
          defaultValue={state.email}
          {...fieldProblem(state.problem, "invalid_email")}
        />
      </div>
      <input type="hidden" name="next" value={next} />
      <Problem id={FORM_PROBLEM_ID} problem={state.problem} />
      <Button type="submit" aria-disabled={isPending} className="w-full">
        {t("emailMeACode")}
      </Button>
    </form>
  );
}
