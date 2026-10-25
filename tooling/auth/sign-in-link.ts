const USAGE =
  "usage: SUPABASE_URL=<api url> SUPABASE_SECRET_KEY=<key> bun tooling/auth/sign-in-link.ts <email> <dashboard url>\n";

type SignInLink =
  | { readonly ok: true; readonly link: URL }
  | { readonly ok: false; readonly problem: string };

function httpUrl(raw: string | undefined): URL | undefined {
  const url = raw === undefined ? null : URL.parse(raw);
  return url?.protocol === "http:" || url?.protocol === "https:" ? url : undefined;
}

function readAnswer(email: string, dashboard: URL, status: number, body: unknown): SignInLink {
  if (typeof body !== "object" || body === null) {
    return { ok: false, problem: `GoTrue answered ${status} with no JSON object` };
  }
  if (status !== 200) {
    const code =
      "error_code" in body && typeof body.error_code === "string"
        ? body.error_code
        : "with no error_code";
    return { ok: false, problem: `GoTrue answered ${status} ${code}` };
  }
  const kind = "verification_type" in body ? body.verification_type : undefined;
  if (kind === "signup") {
    return { ok: false, problem: `no User had ${email}, so GoTrue created one` };
  }
  const token = "hashed_token" in body ? body.hashed_token : undefined;
  if (kind !== "magiclink" || typeof token !== "string" || token === "") {
    return { ok: false, problem: `GoTrue answered ${status} with no magic link token` };
  }
  const link = new URL("/verify", dashboard);
  link.searchParams.set("token_hash", token);
  return { ok: true, link };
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
  return readAnswer(email, dashboard, response.status, body);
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
const answer = await signInLink(supabase, secretKey, email, dashboard);
if (!answer.ok) {
  process.stderr.write(`sign-in-link: ${answer.problem}\n`);
  process.exit(1);
}
process.stdout.write(`${answer.link.href}\n`);
