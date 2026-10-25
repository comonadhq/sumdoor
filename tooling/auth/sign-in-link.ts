const USAGE =
  "usage: SUPABASE_URL=<api url> SUPABASE_SECRET_KEY=<key> bun tooling/auth/sign-in-link.ts <email> <dashboard url>\n";

type SignInLink =
  | { readonly kind: "link"; readonly link: URL }
  | { readonly kind: "created"; readonly userId: string }
  | { readonly kind: "refused"; readonly problem: string };

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function httpUrl(raw: string | undefined): URL | undefined {
  const url = raw === undefined ? null : URL.parse(raw);
  return url?.protocol === "http:" || url?.protocol === "https:" ? url : undefined;
}

function isLocalStack(api: URL): boolean {
  return api.protocol === "http:" && api.hostname === "127.0.0.1" && api.port !== "";
}

function readAnswer(dashboard: URL, status: number, body: unknown): SignInLink {
  if (!isRecord(body)) {
    return { kind: "refused", problem: `GoTrue answered ${status} with no JSON object` };
  }
  if (status !== 200) {
    const code = typeof body.error_code === "string" ? body.error_code : "with no error_code";
    return { kind: "refused", problem: `GoTrue answered ${status} ${code}` };
  }
  const { verification_type: kind, hashed_token: token, id } = body;
  if (kind === "signup") {
    return typeof id === "string" && id !== ""
      ? { kind: "created", userId: id }
      : { kind: "refused", problem: `GoTrue answered ${status} signup with no User id` };
  }
  if (kind !== "magiclink" || typeof token !== "string" || token === "") {
    return { kind: "refused", problem: `GoTrue answered ${status} with no magic link token` };
  }
  const link = new URL("/verify", dashboard);
  link.searchParams.set("token_hash", token);
  return { kind: "link", link };
}

async function signInLink(
  supabase: URL,
  secretKey: string,
  email: string,
  dashboard: URL,
): Promise<SignInLink> {
  const response = await fetch(new URL("/auth/v1/admin/generate_link", supabase), {
    method: "POST",
    headers: { apikey: secretKey, "content-type": "application/json" },
    body: JSON.stringify({ type: "magiclink", email }),
  });
  const body: unknown = await response.json();
  return readAnswer(dashboard, response.status, body);
}

async function deleteUser(supabase: URL, secretKey: string, userId: string): Promise<string> {
  const response = await fetch(new URL(`/auth/v1/admin/users/${userId}`, supabase), {
    method: "DELETE",
    headers: { apikey: secretKey },
  });
  return response.status === 200
    ? "sign-in-link deleted it"
    : `deleting it answered ${response.status}`;
}

const [email, dashboardArg, ...rest] = process.argv.slice(2);
const supabase = httpUrl(process.env.SUPABASE_URL);
const secretKey = process.env.SUPABASE_SECRET_KEY ?? "";
const dashboard = httpUrl(dashboardArg);
if (
  email === undefined ||
  email === "" ||
  dashboard === undefined ||
  rest.length > 0 ||
  supabase === undefined ||
  secretKey === ""
) {
  process.stderr.write(USAGE);
  process.exit(2);
}
if (!isLocalStack(supabase)) {
  process.stderr.write(
    `sign-in-link: SUPABASE_URL is ${process.env.SUPABASE_URL}, not a local stack's http://127.0.0.1:<port>\n`,
  );
  process.exit(2);
}
const answer = await signInLink(supabase, secretKey, email, dashboard);
switch (answer.kind) {
  case "link":
    process.stdout.write(`${answer.link.href}\n`);
    break;
  case "created":
    process.stderr.write(
      `sign-in-link: no User had ${email}, so GoTrue created one, and ${await deleteUser(supabase, secretKey, answer.userId)}\n`,
    );
    process.exit(1);
    break;
  case "refused":
    process.stderr.write(`sign-in-link: ${answer.problem}\n`);
    process.exit(1);
    break;
  default: {
    const unhandled: never = answer;
    throw new Error(`sign-in-link: unhandled answer ${JSON.stringify(unhandled)}`);
  }
}
