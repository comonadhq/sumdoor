import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { DEFAULT_APP_BASE, DEFAULT_BASE, DEFAULT_PROJECT_ID, LANE_PORTS } from "./lanes";
import {
  configValues,
  laneConfigValues,
  mintedEnv,
  parseEnv,
  renderConfig,
  renderedBases,
  renderEnv,
  setEnv,
} from "./render";

const SUPABASE = resolve(import.meta.dir, "../../packages/supabase/supabase");
const TEMPLATE = readFileSync(resolve(SUPABASE, "config.toml.template"), "utf8");
const CONFIG = readFileSync(resolve(SUPABASE, "config.toml"), "utf8");
const SEED_PATHS = [
  "./seed.sql",
  "./seed/lanes/a.sql",
  "./seed/lanes/b.sql",
  "./seed/lanes/c.sql",
  "./seed/lanes/ops.sql",
  "./seed/screenshots.sql",
];

function rendered(values: ReadonlyMap<string, string>): string {
  const result = renderConfig(TEMPLATE, values);
  if (!result.ok) throw new Error(result.problems.join("\n"));
  return result.text;
}

function planted(text: string, find: string, replace: string): string {
  const count = text.split(find).length - 1;
  if (count !== 1) throw new Error(`planted: ${JSON.stringify(find)} matched ${count} times`);
  return text.replace(find, replace);
}

function isTable(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function flatten(node: unknown, prefix = ""): Record<string, unknown> {
  if (!isTable(node)) return { [prefix]: node };
  return Object.fromEntries(
    Object.entries(node).flatMap(([key, value]) =>
      Object.entries(flatten(value, prefix === "" ? key : `${prefix}.${key}`)),
    ),
  );
}

const KEY = "0123456789abcdef".repeat(4);

const DEFAULT_STACK = configValues(
  DEFAULT_PROJECT_ID,
  { app: DEFAULT_APP_BASE, supabase: DEFAULT_BASE },
  {
    siteUrl: "https://app.sumdoor.localhost",
    redirectUrls: ["http://localhost:3501/**", "https://app.sumdoor.localhost/**"],
  },
  SEED_PATHS,
);

describe("config.toml.template", () => {
  test("[control:studio-empty] default and fresh lane configurations explicitly disable the Studio provider key", () => {
    for (const text of [
      CONFIG,
      rendered(DEFAULT_STACK),
      rendered(laneConfigValues("a", LANE_PORTS.a)),
    ]) {
      const config = flatten(Bun.TOML.parse(text));
      expect({ enabled: config["studio.enabled"], key: config["studio.openai_api_key"] }).toEqual({
        enabled: true,
        key: "",
      });
    }
  });

  test("rendered for the default stack is the committed config.toml, key for key", () => {
    expect(Bun.TOML.parse(rendered(DEFAULT_STACK))).toEqual(Bun.TOML.parse(CONFIG));
  });

  test("planted: one value changed in config.toml no longer matches", () => {
    const changed = planted(CONFIG, "max_rows = 1000", "max_rows = 999");
    expect(Bun.TOML.parse(rendered(DEFAULT_STACK))).not.toEqual(Bun.TOML.parse(changed));
  });

  test("rendered for lane a holds its project id, its block's ports and its dashboard origin", () => {
    const lane = flatten(Bun.TOML.parse(rendered(laneConfigValues("a", LANE_PORTS.a))));
    const picked = Object.fromEntries(
      Object.entries(lane).filter(([key]) =>
        /(?:^project_id|port|^auth\.site_url|_urls|^db\.seed\.sql_paths)$/.test(key),
      ),
    );
    expect(picked).toEqual({
      project_id: "sumdoor-a",
      "api.port": 56721,
      "db.port": 56722,
      "db.shadow_port": 56720,
      "db.pooler.port": 56729,
      "db.seed.sql_paths": SEED_PATHS,
      "studio.port": 56723,
      "local_smtp.port": 56724,
      "local_smtp.smtp_port": 56725,
      "auth.site_url": "http://localhost:3511",
      "auth.additional_redirect_urls": ["http://localhost:3511/**"],
      "edge_runtime.inspector_port": 56726,
      "analytics.port": 56727,
    });
  });
});

test("every seed file a stack loads is committed", () => {
  expect(SEED_PATHS.filter((path) => !existsSync(join(SUPABASE, path)))).toEqual([]);
});

describe("renderConfig", () => {
  test("fills each {{name}} and leaves GoTrue's {{ .Code }} as it is", () => {
    expect(renderConfig('a = {{x}}\nt = "{{ .Code }}"\n', new Map([["x", "1"]]))).toEqual({
      ok: true,
      text: 'a = 1\nt = "{{ .Code }}"\n',
    });
  });

  test("refuses a placeholder with no value and a value no placeholder uses", () => {
    const values = new Map([
      ["x", "1"],
      ["z", "2"],
    ]);
    expect(renderConfig("a = {{x}}\nb = {{y}}\n", values)).toEqual({
      ok: false,
      problems: ["config.toml.template names {{y}}, which has no value", "{{z}} is never used"],
    });
  });
});

describe("renderedBases", () => {
  test("reads back the bases a lane config was rendered with", () => {
    const bases = { supabase: 58020, app: 3590 };
    expect(renderedBases(rendered(laneConfigValues("ops", bases)))).toEqual(bases);
  });

  test("reads no bases from a config whose site_url is not a raw localhost origin", () => {
    expect(renderedBases(CONFIG)).toBeUndefined();
  });
});

describe("renderEnv", () => {
  test("puts the lane first and the lane's ports on the names the example holds", () => {
    const example = [
      "# local",
      "PORT=3502",
      "DATABASE_URL=postgresql://sumdoor_api:sumdoor_api@127.0.0.1:54822/postgres",
      "OTHER=kept",
      "",
    ].join("\n");
    expect(renderEnv(example, "a", LANE_PORTS.a, () => KEY)).toEqual({
      ok: true,
      text: [
        "SUMDOOR_STACK_LANE=a",
        "# local",
        "PORT=3512",
        "DATABASE_URL=postgresql://sumdoor_api:sumdoor_api@127.0.0.1:56722/postgres",
        "OTHER=kept",
        "SUMDOOR_CORS_ORIGINS=http://localhost:3511",
        "SUMDOOR_WEBSITE_PORT=3510",
        "SUMDOOR_DASHBOARD_PORT=3511",
        "SUMDOOR_DOCS_PORT=3513",
        "NEXT_PUBLIC_API_URL=http://localhost:3512",
        "SMTP_URL=smtp://127.0.0.1:56725",
        "SUMDOOR_APP_URL=http://localhost:3511",
        "SUMDOOR_API_URL=http://localhost:3512",
        `SUMDOOR_EMAIL_LINK_SECRET=${KEY}`,
        `SUMDOOR_ENCRYPTION_KEY=${KEY}`,
        "",
      ].join("\n"),
    });
  });

  test("uses the chosen SMTP port and fresh, independent link keys", () => {
    const render = () => {
      const env = renderEnv("", "ops", { ...LANE_PORTS.ops, supabase: 57220 });
      if (!env.ok) throw new Error(env.problems.join("\n"));
      return parseEnv(env.text);
    };
    const env = render();
    expect(env.get("SMTP_URL")).toBe("smtp://127.0.0.1:57225");
    const secret = env.get("SUMDOOR_EMAIL_LINK_SECRET");
    expect(secret).toMatch(/^[a-f0-9]{64}$/);
    expect(secret).not.toBe(env.get("SUMDOOR_ENCRYPTION_KEY"));
    expect(secret).not.toBe(render().get("SUMDOOR_EMAIL_LINK_SECRET"));
  });

  test("refuses an example value that names a reserved port or the shared stack's alias", () => {
    const example = [
      "PORT=3502",
      "SMTP_URL=smtp://127.0.0.1:54825",
      "SUMDOOR_API_URL=http://localhost:3502",
      "PGPORT=54822",
      "LANE_A_DB=postgresql://x@127.0.0.1:56722/postgres",
      "OTHER_PROJECT=http://127.0.0.1:54321",
      "SUMDOOR_APP_URL=https://app.sumdoor.localhost",
      "SUPPORT_EMAIL=owner@sumdoor.localhost",
      "NEXT_TO_THE_APPS=http://localhost:3504",
      "LANE_B_DOCS=http://localhost:3523",
      "",
    ].join("\n");
    expect(renderEnv(example, "b", LANE_PORTS.b)).toEqual({
      ok: false,
      problems: [
        "PGPORT in .env.example names port 54822, in the shared default stack's 54820–54829; stack:new does not render it for a lane",
        "LANE_A_DB in .env.example names port 56722, in lane a's 56720–56729; stack:new does not render it for a lane",
        "OTHER_PROJECT in .env.example names port 54321, in 54320–54329, a FORBIDDEN_BASES block another local project uses; stack:new does not render it for a lane",
      ],
    });
  });
});

describe("the keys supabase start mints", () => {
  const status = parseEnv(
    [
      "Stopped services: [supabase_imgproxy_sumdoor-a]",
      'API_URL="http://127.0.0.1:56721"',
      'DB_URL="postgresql://postgres:postgres@127.0.0.1:56722/postgres"',
      'PUBLISHABLE_KEY="sb_publishable_x"',
      'SECRET_KEY="sb_secret_y"',
      "",
    ].join("\n"),
  );

  test("are rewritten in place or appended to .env", () => {
    const minted = mintedEnv(status);
    if (!minted.ok) throw new Error(minted.missing.join(", "));
    const env = "SUMDOOR_STACK_LANE=a\nNEXT_PUBLIC_SUPABASE_URL=stale\nPORT=3512\n";
    expect(setEnv(env, minted.entries)).toBe(
      [
        "SUMDOOR_STACK_LANE=a",
        "NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:56721",
        "PORT=3512",
        "SUPABASE_URL=http://127.0.0.1:56721",
        "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=sb_publishable_x",
        "SUPABASE_SECRET_KEY=sb_secret_y",
        "",
      ].join("\n"),
    );
  });

  test("name what supabase status did not print", () => {
    const partial = new Map([...status].filter(([key]) => key !== "SECRET_KEY"));
    expect(mintedEnv(partial)).toEqual({ ok: false, missing: ["SECRET_KEY"] });
  });
});
