import { Code, Layout } from "../../src/components/layout";
import { GOTRUE } from "../../src/gotrue";

export function Reauthentication() {
  return (
    <Layout preview="Your code to confirm a change in Nech">
      <Code>{GOTRUE.token}</Code>
      <p>Enter this code in Nech to confirm that it is you.</p>
      <p>If you did not ask for this code, do not give it to anyone.</p>
    </Layout>
  );
}
