"use client";

import { Button } from "@sumdoor/ui/components/button";
import { Input } from "@sumdoor/ui/components/input";
import { Label } from "@sumdoor/ui/components/label";
import { useTranslations } from "next-intl";
import Link from "next/link";
import { useActionState } from "react";

import { fieldProblem, FORM_PROBLEM_ID, Problem } from "../problem";
import { verifyCode, verifyLink, verifyMfa } from "./actions";

export function CodeForm({ email, next }: { readonly email: string; readonly next: string }) {
  const [state, action, isPending] = useActionState(verifyCode, { email, problem: null });
  const t = useTranslations("auth");
  return (
    <form
      className="grid gap-3"
      action={action}
      onSubmit={(event) => {
        if (isPending) event.preventDefault();
      }}
    >
      <p className="text-sm text-muted-foreground">{t("codeIntro")}</p>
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
      <div className="grid gap-1.5">
        <Label htmlFor="code">{t("codeField")}</Label>
        <Input
          id="code"
          name="code"
          inputMode="numeric"
          autoComplete="one-time-code"
          required
          {...fieldProblem(state.problem, "invalid_code")}
        />
      </div>
      <input type="hidden" name="next" value={next} />
      <Problem id={FORM_PROBLEM_ID} problem={state.problem} />
      <Button type="submit" aria-disabled={isPending} className="w-full">
        {t("signIn")}
      </Button>
      <Button variant="link" render={<Link href={`/login?${new URLSearchParams({ next })}`} />}>
        {t("askForNewCode")}
      </Button>
    </form>
  );
}

export function MfaForm({ next }: { readonly next: string }) {
  const [state, action, isPending] = useActionState(verifyMfa, { problem: null });
  const t = useTranslations("auth");
  return (
    <form
      className="grid gap-3"
      action={action}
      onSubmit={(event) => {
        if (isPending) event.preventDefault();
      }}
    >
      <p className="text-sm text-muted-foreground">{t("mfaNotice")}</p>
      <div className="grid gap-1.5">
        <Label htmlFor="mfa-code">{t("mfaCodeField")}</Label>
        <Input
          id="mfa-code"
          name="code"
          inputMode="numeric"
          autoComplete="one-time-code"
          required
          {...fieldProblem(state.problem, "invalid_code")}
        />
      </div>
      <input type="hidden" name="next" value={next} />
      <Problem id={FORM_PROBLEM_ID} problem={state.problem} />
      <Button type="submit" aria-disabled={isPending} className="w-full">
        {t("mfaVerify")}
      </Button>
      <Button variant="link" render={<Link href={`/login?${new URLSearchParams({ next })}`} />}>
        {t("askForNewCode")}
      </Button>
    </form>
  );
}

export function LinkForm({ tokenHash }: { readonly tokenHash: string }) {
  const [state, action, isPending] = useActionState(verifyLink, { problem: null });
  const t = useTranslations("auth");
  return (
    <form
      className="grid gap-3"
      action={action}
      onSubmit={(event) => {
        if (isPending) event.preventDefault();
      }}
    >
      <p className="text-sm text-muted-foreground">{t("linkIntro")}</p>
      <input type="hidden" name="token_hash" value={tokenHash} />
      <Problem id={FORM_PROBLEM_ID} problem={state.problem} />
      <Button type="submit" aria-disabled={isPending} className="w-full">
        {t("signIn")}
      </Button>
      {state.problem === null ? null : (
        <Button variant="link" render={<Link href="/login" />}>
          {t("askForNewCode")}
        </Button>
      )}
    </form>
  );
}
