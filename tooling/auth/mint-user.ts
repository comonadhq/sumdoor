import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { type Lane, laneProjectId, parseLane } from "../stack/lanes";
import { repoRoot, stackDir } from "../stack/new";
import { parseEnv } from "../stack/render";

const USAGE = "usage: bun tooling/auth/mint-user.ts --email <email>\n";
const NO_LANE = ".env names no lane stack this worktree rendered; run bun run stack:new <lane>";

type Target =
  | { readonly ok: true; readonly api: URL; readonly secretKey: string }
  | { readonly ok: false; readonly problem: string };

type Minted =
  | { readonly ok: true; readonly id: string; readonly email: string }
  | { readonly ok: false; readonly problem: string };

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function renderedApiPort(root: string, lane: Lane): number | undefined {
  const path = join(stackDir(root, lane), "supabase/config.toml");
  if (!existsSync(path)) return undefined;
  const config: unknown = Bun.TOML.parse(readFileSync(path, "utf8"));
  if (!isRecord(config) || config.project_id !== laneProjectId(lane) || !isRecord(config.api)) {
    return undefined;
  }
  return typeof config.api.port === "number" ? config.api.port : undefined;
}

function laneTarget(root: string): Target {
  const envPath = join(root, ".env");
  const env = parseEnv(existsSync(envPath) ? readFileSync(envPath, "utf8") : "");
  const lane = parseLane(env.get("NECH_STACK_LANE") ?? "");
  const port = lane.ok ? renderedApiPort(root, lane.lane) : undefined;
  if (!lane.ok || port === undefined) return { ok: false, problem: NO_LANE };
  const expected = `http://127.0.0.1:${port}`;
  const raw = env.get("SUPABASE_URL");
  const api = URL.parse(raw ?? "");
  if (api === null || api.origin !== expected) {
    return {
      ok: false,
      problem: `SUPABASE_URL in .env is ${raw ?? "missing"}, not lane ${lane.lane}'s ${expected}`,
    };
  }
  const secretKey = env.get("SUPABASE_SECRET_KEY") ?? "";
  if (secretKey === "") {
    return { ok: false, problem: `.env has no SUPABASE_SECRET_KEY for lane ${lane.lane}` };
  }
  return { ok: true, api, secretKey };
}

function readAnswer(status: number, body: unknown): Minted {
  if (!isRecord(body)) {
    return { ok: false, problem: `GoTrue answered ${status} with no JSON object` };
  }
  if (status !== 200) {
    const code = typeof body.error_code === "string" ? body.error_code : "with no error_code";
    return { ok: false, problem: `GoTrue answered ${status} ${code}` };
  }
  const { id, email } = body;
  if (typeof id !== "string" || typeof email !== "string") {
    return { ok: false, problem: `GoTrue answered ${status} with no User id and email` };
  }
  return { ok: true, id, email };
}

async function mintUser(api: URL, secretKey: string, email: string): Promise<Minted> {
  const response = await fetch(new URL("/auth/v1/admin/users", api), {
    method: "POST",
    headers: { apikey: secretKey, "content-type": "application/json" },
    body: JSON.stringify({ email, email_confirm: true }),
  });
  const body: unknown = await response.json();
  return readAnswer(response.status, body);
}

const [flag, email, ...rest] = process.argv.slice(2);
if (flag !== "--email" || email === undefined || email === "" || rest.length > 0) {
  process.stderr.write(USAGE);
  process.exit(2);
}
const target = laneTarget(repoRoot());
if (!target.ok) {
  process.stderr.write(`mint-user: ${target.problem}\n`);
  process.exit(2);
}
const minted = await mintUser(target.api, target.secretKey, email);
if (!minted.ok) {
  process.stderr.write(`mint-user: ${minted.problem}\n`);
  process.exit(1);
}
process.stdout.write(`${JSON.stringify({ id: minted.id, email: minted.email })}\n`);
