"use client";

import { useActionState } from "react";
import { FORM_PROBLEM_ID, fieldProblem, Problem } from "../problem";
import { type LoginState, requestCode } from "./actions";

const START: LoginState = { email: "", problem: null };

export function LoginForm({ next }: { readonly next: string }) {
  const [state, action, isPending] = useActionState(requestCode, START);
  return (
    <form
      action={action}
      onSubmit={(event) => {
        if (isPending) event.preventDefault();
      }}
    >
      <label htmlFor="email">Email address</label>
      <input
        id="email"
        name="email"
        type="email"
        autoComplete="email"
        required
        defaultValue={state.email}
        {...fieldProblem(state.problem, "invalid_email")}
      />
      <input type="hidden" name="next" value={next} />
      <Problem id={FORM_PROBLEM_ID} problem={state.problem} />
      <button type="submit" aria-disabled={isPending}>
        Email me a code
      </button>
    </form>
  );
}
