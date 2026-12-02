"use server";

import { createServerSupabase } from "@sumdoor/supabase/clients/server";
import { redirect } from "next/navigation";
import { z } from "zod";

import { authOutcome } from "../auth-outcome";
import { formField } from "../form-field";
import type { SignInProblem } from "../problem";
import { providerChoice, providerFailedPath } from "../providers";
import { safeNext } from "../safe-next";
import { rememberSignInEmail, SignInEmail } from "../sign-in-email";

export type LoginState = {
  readonly email: string;
  readonly problem: Extract<SignInProblem, "invalid_email" | "unavailable"> | null;
};

const AppUrl = z.url({ protocol: /^https?$/ });

export async function requestCode(_previous: LoginState, form: FormData): Promise<LoginState> {
  const typed = formField(form, "email");
  const email = SignInEmail.safeParse(typed);
  if (!email.success) return { email: typed, problem: "invalid_email" };
  const supabase = await createServerSupabase("read-write");
  const { error } = await supabase.auth.signInWithOtp({
    email: email.data,
    options: { shouldCreateUser: false },
  });
  if (authOutcome(error) === "unavailable") return { email: email.data, problem: "unavailable" };
  await rememberSignInEmail(email.data);
  redirect(`/verify?${new URLSearchParams({ next: safeNext(formField(form, "next")) })}`);
}

export async function continueWithProvider(form: FormData): Promise<void> {
  const next = safeNext(formField(form, "next"));
  const provider = providerChoice(formField(form, "provider"));
  if (provider === null) redirect(providerFailedPath(next));
  const callback = new URL("/oauth-callback", AppUrl.parse(process.env.NEXT_PUBLIC_APP_URL));
  callback.searchParams.set("next", next);
  const supabase = await createServerSupabase("read-write");
  const { data, error } = await supabase.auth.signInWithOAuth({
    provider,
    options: { redirectTo: callback.toString() },
  });
  redirect(error === null ? data.url : providerFailedPath(next));
}
