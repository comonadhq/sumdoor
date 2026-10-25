"use server";

import { createServerSupabase } from "@nech/supabase/clients/server";
import { redirect } from "next/navigation";
import { z } from "zod";
import { authOutcome } from "../auth-outcome";
import { formField } from "../form-field";
import type { SignInProblem } from "../problem";
import { enabledProviders, PROVIDERS } from "../providers";
import { safeNext } from "../safe-next";
import { rememberSignInEmail, SignInEmail } from "../sign-in-email";

export type LoginState = {
  readonly email: string;
  readonly problem: Extract<SignInProblem, "invalid_email" | "unavailable"> | null;
};

const ProviderChoice = z.enum(PROVIDERS);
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
  const provider = ProviderChoice.safeParse(formField(form, "provider"));
  if (!provider.success || !enabledProviders().includes(provider.data)) {
    redirect("/login?error=provider_failed");
  }
  const callback = new URL("/oauth-callback", AppUrl.parse(process.env.NEXT_PUBLIC_APP_URL));
  callback.searchParams.set("next", safeNext(formField(form, "next")));
  const supabase = await createServerSupabase("read-write");
  const { data, error } = await supabase.auth.signInWithOAuth({
    provider: provider.data,
    options: { redirectTo: callback.toString() },
  });
  redirect(error === null ? data.url : "/login?error=provider_failed");
}
