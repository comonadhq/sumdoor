"use client";

import { Button } from "@nech/ui/components/button";
import { Input } from "@nech/ui/components/input";
import { Label } from "@nech/ui/components/label";
import Link from "next/link";
import { useActionState } from "react";
import { FORM_PROBLEM_ID, fieldProblem, Problem } from "../problem";
import { verifyCode, verifyLink } from "./actions";

export function CodeForm({ email, next }: { readonly email: string; readonly next: string }) {
  const [state, action, isPending] = useActionState(verifyCode, { email, problem: null });
  return (
    <form
      className="grid gap-2"
      action={action}
      onSubmit={(event) => {
        if (isPending) event.preventDefault();
      }}
    >
      <p>Enter the code from the email we sent you.</p>
      <Label htmlFor="email">Email address</Label>
      <Input
        id="email"
        name="email"
        type="email"
        autoComplete="email"
        required
        defaultValue={state.email}
        {...fieldProblem(state.problem, "invalid_email")}
      />
      <Label htmlFor="code">Code</Label>
      <Input
        id="code"
        name="code"
        inputMode="numeric"
        autoComplete="one-time-code"
        required
        {...fieldProblem(state.problem, "invalid_code")}
      />
      <input type="hidden" name="next" value={next} />
      <Problem id={FORM_PROBLEM_ID} problem={state.problem} />
      <Button type="submit" aria-disabled={isPending}>
        Sign in
      </Button>
      <Button asChild variant="link">
        <Link href={`/login?${new URLSearchParams({ next })}`}>Ask for a new code</Link>
      </Button>
    </form>
  );
}

export function LinkForm({ tokenHash }: { readonly tokenHash: string }) {
  const [state, action, isPending] = useActionState(verifyLink, { problem: null });
  return (
    <form
      className="grid gap-2"
      action={action}
      onSubmit={(event) => {
        if (isPending) event.preventDefault();
      }}
    >
      <p>Press the button to finish signing in.</p>
      <input type="hidden" name="token_hash" value={tokenHash} />
      <Problem id={FORM_PROBLEM_ID} problem={state.problem} />
      <Button type="submit" aria-disabled={isPending}>
        Sign in
      </Button>
      {state.problem === null ? null : (
        <Button asChild variant="link">
          <Link href="/login">Ask for a new code</Link>
        </Button>
      )}
    </form>
  );
}
