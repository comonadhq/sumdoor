import { Code, Layout } from "../../src/components/layout";
import { GOTRUE } from "../../src/gotrue";

export function EmailChange() {
  return (
    <Layout preview="Your code to change the email address you use for Sumdoor">
      <Code>{GOTRUE.token}</Code>
      <p>{`Enter this code in Sumdoor to change your email address to ${GOTRUE.newEmail}.`}</p>
      <p>
        If you did not ask for this change, do not give this code to anyone. Your email address
        stays the same.
      </p>
    </Layout>
  );
}
