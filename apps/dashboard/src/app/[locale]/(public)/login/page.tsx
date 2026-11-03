import { Button } from "@nech/ui/components/button";
import { Problem } from "../problem";
import { enabledProviders, type Provider } from "../providers";
import { safeNext } from "../safe-next";
import { continueWithProvider } from "./actions";
import { LoginForm } from "./login-form";

const PROVIDER_BUTTON = {
  google: "Continue with Google",
  apple: "Continue with Apple",
} satisfies Record<Provider, string>;

export default async function LoginPage({ searchParams }: PageProps<"/[locale]/login">) {
  const { next, error } = await searchParams;
  const target = safeNext(typeof next === "string" ? next : null);
  return (
    <main className="grid max-w-sheet gap-4 p-4 md:p-6">
      <h1>Sign in to Nech</h1>
      <Problem
        id="provider-problem"
        problem={error === "provider_failed" ? "provider_failed" : null}
      />
      <LoginForm next={target} />
      {enabledProviders().map((provider) => (
        <form key={provider} action={continueWithProvider}>
          <input type="hidden" name="provider" value={provider} />
          <input type="hidden" name="next" value={target} />
          <Button type="submit" variant="outline">
            {PROVIDER_BUTTON[provider]}
          </Button>
        </form>
      ))}
    </main>
  );
}
