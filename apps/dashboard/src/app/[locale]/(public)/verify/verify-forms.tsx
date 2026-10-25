"use client";

import Link from "next/link";
import { useActionState } from "react";
import { FORM_PROBLEM_ID, fieldProblem, Problem } from "../problem";
import { verifyCode, verifyLink } from "./actions";

export function CodeForm({ email, next }: { readonly email: string; readonly next: string }) {
  const [state, action, isPending] = useActionState(verifyCode, { email, problem: null });
  return (
    <form
      action={action}
      onSubmit={(event) => {
        if (isPending) event.preventDefault();
      }}
    >
      <p>Enter the code from the email we sent you.</p>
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
      <label htmlFor="code">Code</label>
      <input
        id="code"
        name="code"
        inputMode="numeric"
        autoComplete="one-time-code"
        required
        {...fieldProblem(state.problem, "invalid_code")}
      />
      <input type="hidden" name="next" value={next} />
      <Problem id={FORM_PROBLEM_ID} problem={state.problem} />
      <button type="submit" aria-disabled={isPending}>
        Sign in
      </button>
      <Link href={`/login?${new URLSearchParams({ next })}`}>Ask for a new code</Link>
    </form>
  );
}

export function LinkForm({ tokenHash }: { readonly tokenHash: string }) {
  const [state, action, isPending] = useActionState(verifyLink, { problem: null });
  return (
    <form
      action={action}
      onSubmit={(event) => {
        if (isPending) event.preventDefault();
      }}
    >
      <p>Press the button to finish signing in.</p>
      <input type="hidden" name="token_hash" value={tokenHash} />
      <Problem id={FORM_PROBLEM_ID} problem={state.problem} />
      <button type="submit" aria-disabled={isPending}>
        Sign in
      </button>
      {state.problem === null ? null : <Link href="/login">Ask for a new code</Link>}
    </form>
  );
}
