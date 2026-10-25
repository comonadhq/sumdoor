import { safeNext } from "../safe-next";
import { signInEmail } from "../sign-in-email";
import { CodeForm, LinkForm } from "./verify-forms";

export default async function VerifyPage({ searchParams }: PageProps<"/[locale]/verify">) {
  const { next, token_hash: tokenHash } = await searchParams;
  if (typeof tokenHash === "string") {
    return (
      <main>
        <h1>Sign in to Nech</h1>
        <LinkForm tokenHash={tokenHash} />
      </main>
    );
  }
  return (
    <main>
      <h1>Enter your code</h1>
      <CodeForm
        email={await signInEmail()}
        next={safeNext(typeof next === "string" ? next : null)}
      />
    </main>
  );
}
