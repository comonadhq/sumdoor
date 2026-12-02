"use server";

import { createServerSupabase } from "@sumdoor/supabase/clients/server";
import { redirect } from "next/navigation";
import { z } from "zod";

import { authOutcome } from "../auth-outcome";
import { formField } from "../form-field";
import type { SignInProblem } from "../problem";
import { safeNext } from "../safe-next";
import { forgetSignInEmail, SignInEmail } from "../sign-in-email";

export type CodeState = {
  readonly email: string;
  readonly problem: Extract<SignInProblem, "invalid_email" | "invalid_code" | "unavailable"> | null;
};

export type LinkState = {
  readonly problem: Extract<SignInProblem, "invalid_link" | "unavailable"> | null;
};

export type MfaState = {
  readonly problem: Extract<SignInProblem, "invalid_code" | "unavailable"> | null;
};

const OtpCode = z.string().trim().regex(/^\d+$/);

export async function verifyCode(_previous: CodeState, form: FormData): Promise<CodeState> {
  const typed = formField(form, "email");
  const email = SignInEmail.safeParse(typed);
  if (!email.success) return { email: typed, problem: "invalid_email" };
  const code = OtpCode.safeParse(formField(form, "code"));
  if (!code.success) return { email: email.data, problem: "invalid_code" };
  const supabase = await createServerSupabase("read-write");
  const { error } = await supabase.auth.verifyOtp({
    email: email.data,
    token: code.data,
    type: "email",
  });
  switch (authOutcome(error)) {
    case "refused":
      return { email: email.data, problem: "invalid_code" };
    case "unavailable":
      return { email: email.data, problem: "unavailable" };
    case "ok":
      await forgetSignInEmail();
      redirect(safeNext(formField(form, "next")));
  }
}

export async function verifyMfa(_previous: MfaState, form: FormData): Promise<MfaState> {
  const next = safeNext(formField(form, "next"));
  const code = OtpCode.safeParse(formField(form, "code"));
  if (!code.success) return { problem: "invalid_code" };
  const supabase = await createServerSupabase("read-write");
  const { data: factors, error: listError } = await supabase.auth.mfa.listFactors();
  if (
    listError !== null &&
    (listError.name === "AuthSessionMissingError" || listError.status === 401)
  ) {
    redirect(`/login?${new URLSearchParams({ next })}`);
  }
  switch (authOutcome(listError)) {
    case "refused":
      return { problem: "invalid_code" };
    case "unavailable":
      return { problem: "unavailable" };
    case "ok":
      break;
  }
  const factor = factors?.totp.find((item) => item.status === "verified");
  if (factor === undefined) {
    return { problem: "unavailable" };
  }
  const { error } = await supabase.auth.mfa.challengeAndVerify({
    factorId: factor.id,
    code: code.data,
  });
  switch (authOutcome(error)) {
    case "refused":
      return { problem: "invalid_code" };
    case "unavailable":
      return { problem: "unavailable" };
    case "ok":
      redirect(next);
  }
}

export async function verifyLink(_previous: LinkState, form: FormData): Promise<LinkState> {
  const supabase = await createServerSupabase("read-write");
  const { error } = await supabase.auth.verifyOtp({
    token_hash: formField(form, "token_hash"),
    type: "email",
  });
  switch (authOutcome(error)) {
    case "refused":
      return { problem: "invalid_link" };
    case "unavailable":
      return { problem: "unavailable" };
    case "ok":
      await forgetSignInEmail();
      redirect("/");
  }
}
