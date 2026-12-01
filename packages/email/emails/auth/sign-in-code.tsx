import { Code, Layout } from "../../src/components/layout";
import { GOTRUE } from "../../src/gotrue";

export function SignInCode() {
  return (
    <Layout preview="Your code to sign in to Sumdoor">
      <Code>{GOTRUE.token}</Code>
      <p>Enter this code on the Sumdoor sign-in page. You can use it once.</p>
      <p>
        <a href={`${GOTRUE.siteUrl}/verify?token_hash=${GOTRUE.tokenHash}`}>
          Or sign in with this link
        </a>
      </p>
      <p>The link opens a page that asks you to confirm before it signs you in.</p>
      <p>If you did not ask for this code, you can ignore this email.</p>
    </Layout>
  );
}
