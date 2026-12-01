import { cookies } from "next/headers";
import { z } from "zod";

export const SignInEmail = z.string().trim().pipe(z.email());

const COOKIE = "sumdoor-sign-in-email";

export async function rememberSignInEmail(email: string): Promise<void> {
  (await cookies()).set(COOKIE, email, { httpOnly: true, path: "/", sameSite: "lax" });
}

export async function signInEmail(): Promise<string> {
  return (await cookies()).get(COOKIE)?.value ?? "";
}

export async function forgetSignInEmail(): Promise<void> {
  (await cookies()).delete(COOKIE);
}
