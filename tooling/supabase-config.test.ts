// Supabase local config (B02 Contracts › Ports, D63; ADR 0009 D3): packages/supabase/supabase/config.toml
// runs the default stack on the 54820 decade beside the owner's other projects. Project `sumdoor`; the
// pinned services on their contract ports; every port of an enabled service on 54820–54828 and every
// port at all inside the decade 54820–54829 (a disabled service may hold 54829, never bind it); Auth's
// site URL and redirect list on the portless dashboard alias; `private` kept out of PostgREST; the seed
// on, so `supabase db reset` gives the two login roles their local passwords. B04/S5 renders lane copies
// from this file and tooling/stack/lanes.test.ts then pins the lane tables.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { LANE_PORTS } from "./stack/lanes";
import { laneConfigValues, renderConfig } from "./stack/render";

const CONFIG = resolve(import.meta.dir, "../packages/supabase/supabase/config.toml");

// Source: docs/product/blocks/B02.md, Contracts › Ports (D63); the edge inspector's 54826 is B02/S1's
// choice inside the decade.
export const PINNED: Readonly<Record<string, number>> = {
  "db.shadow_port": 54820,
  "api.port": 54821,
  "db.port": 54822,
  "studio.port": 54823,
  "local_smtp.port": 54824,
  "local_smtp.smtp_port": 54825,
  "edge_runtime.inspector_port": 54826,
  "analytics.port": 54827,
};
// The vector container binds no host port unless `analytics.vector_port` is set (the CLI's default is
// 0); set, it is the contract's 54828.
export const PINNED_IF_SET: Readonly<Record<string, number>> = { "analytics.vector_port": 54828 };
const BOUND = { min: 54820, max: 54828 };
const DECADE = { min: 54820, max: 54829 };
const PROJECT_ID = "sumdoor";
const SITE_URL = "https://app.sumdoor.localhost";
const REDIRECT_URLS = ["http://localhost:3501/**", "https://app.sumdoor.localhost/**"];
const PORT_KEY = /(?:^|_)port$/;

type Table = Record<string, unknown>;

function isTable(value: unknown): value is Table {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function at(root: Table, path: string): unknown {
  let node: unknown = root;
  for (const key of path.split(".")) {
    if (!isTable(node)) return undefined;
    node = node[key];
  }
  return node;
}

// Every `*port` key with the path to it and whether its service is on: a table, or any table above
// it, with `enabled = false` binds nothing.
function ports(
  node: Table,
  prefix = "",
  enabled = true,
): { path: string; port: unknown; on: boolean }[] {
  const on = enabled && node.enabled !== false;
  const found: { path: string; port: unknown; on: boolean }[] = [];
  for (const [key, value] of Object.entries(node)) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (isTable(value)) found.push(...ports(value, path, on));
    else if (PORT_KEY.test(key)) found.push({ path, port: value, on });
  }
  return found;
}

function stringList(value: unknown): string[] | null {
  return Array.isArray(value) && value.every((item) => typeof item === "string") ? value : null;
}

export function checkConfig(text: string): string[] {
  let parsed: unknown;
  try {
    parsed = Bun.TOML.parse(text);
  } catch (error) {
    return [`config.toml does not parse: ${String(error)}`];
  }
  if (!isTable(parsed)) return ["config.toml is not a table"];
  const problems: string[] = [];
  if (parsed.project_id !== PROJECT_ID) {
    problems.push(`project_id is ${JSON.stringify(parsed.project_id)}, not "${PROJECT_ID}"`);
  }
  for (const [path, port] of Object.entries(PINNED)) {
    const value = at(parsed, path);
    if (value !== port) problems.push(`${path} is ${JSON.stringify(value)}, not ${port}`);
  }
  for (const [path, port] of Object.entries(PINNED_IF_SET)) {
    const value = at(parsed, path);
    if (value !== undefined && value !== 0 && value !== port) {
      problems.push(`${path} is ${JSON.stringify(value)}, not ${port}`);
    }
  }
  for (const { path, port, on } of ports(parsed)) {
    if (typeof port !== "number" || port === 0) continue;
    const range = on ? BOUND : DECADE;
    if (port < range.min || port > range.max) {
      problems.push(
        `${path} = ${port} is outside ${range.min}–${range.max}${on ? " for an enabled service" : ""}`,
      );
    }
  }
  if (at(parsed, "auth.site_url") !== SITE_URL) {
    problems.push(
      `auth.site_url is ${JSON.stringify(at(parsed, "auth.site_url"))}, not ${SITE_URL}`,
    );
  }
  const redirects = stringList(at(parsed, "auth.additional_redirect_urls"));
  if (JSON.stringify(redirects) !== JSON.stringify(REDIRECT_URLS)) {
    problems.push(
      `auth.additional_redirect_urls is ${JSON.stringify(redirects)}, not ${JSON.stringify(REDIRECT_URLS)}`,
    );
  }
  // CLI 2.117.0 loads a plain string for either key and reads `schemas = "public,private"` as the
  // two schemas (`supabase gen types` then emits `private`), so any form but a list of strings is
  // refused here, never skipped. An absent key is left to the CLI's default; for `schemas` that is
  // `public` and `graphql_public`.
  for (const path of ["api.schemas", "api.extra_search_path"]) {
    const value = at(parsed, path);
    if (value === undefined) continue;
    const list = stringList(value);
    if (list === null) problems.push(`${path} is not a list of strings`);
    else if (list.includes("private")) {
      problems.push(`${path} exposes the private schema to PostgREST`);
    }
  }
  if (at(parsed, "db.seed.enabled") !== true) problems.push("db.seed.enabled is not true");
  if (!stringList(at(parsed, "db.seed.sql_paths"))?.includes("./seed.sql")) {
    problems.push("db.seed.sql_paths does not load ./seed.sql");
  }
  return problems;
}

const REAL = readFileSync(CONFIG, "utf8");

// The real file with one line replaced; throws when the line is not there exactly once, so a planted
// control can never pass by matching nothing.
function planted(find: string, replace: string): string {
  const matches = REAL.match(new RegExp(find, "gm"));
  if (matches?.length !== 1)
    throw new Error(`planted: ${String(find)} matched ${matches?.length ?? 0}`);
  return REAL.replace(new RegExp(find, "m"), replace);
}

describe("supabase config.toml", () => {
  test("holds the Ports contract, keeps private out of PostgREST and seeds on reset", () => {
    expect(checkConfig(REAL)).toEqual([]);
  });

  test("[control:T45-config] local Auth and a rendered lane both allow TOTP enrolment and verification", () => {
    const template = readFileSync(`${CONFIG}.template`, "utf8");
    const lane = renderConfig(template, laneConfigValues("c", LANE_PORTS.c));
    if (!lane.ok) throw new Error(lane.problems.join("\n"));
    for (const text of [REAL, lane.text]) {
      expect(Bun.TOML.parse(text)).toMatchObject({
        auth: { mfa: { totp: { enroll_enabled: true, verify_enabled: true } } },
      });
    }
  });

  const reds: [string, () => string, string][] = [
    ["db.port moved off the contract", () => planted("^port = 54822$", "port = 54322"), "db.port"],
    [
      "project_id renamed",
      () => planted('^project_id = "sumdoor"$', 'project_id = "other"'),
      "project_id",
    ],
    [
      "the disabled pooler switched on at 54829",
      () => planted("^(\\[db\\.pooler\\]\\n)enabled = false$", "$1enabled = true"),
      "db.pooler.port = 54829 is outside 54820–54828",
    ],
    [
      "a vector port in another project's decade",
      () => planted("^(\\[analytics\\]\\n)", "$1vector_port = 54328\n"),
      "analytics.vector_port",
    ],
    [
      "an extra port outside the decade",
      () => planted("^(\\[local_smtp\\]\\n)", "$1pop3_port = 54326\n"),
      "local_smtp.pop3_port = 54326",
    ],
    [
      "site_url on a raw port",
      () =>
        planted(
          '^site_url = "https://app.sumdoor.localhost"$',
          'site_url = "http://localhost:3501"',
        ),
      "auth.site_url",
    ],
    [
      "a redirect URL dropped",
      () =>
        planted(
          '^additional_redirect_urls = \\["http://localhost:3501/\\*\\*", "https://app.sumdoor.localhost/\\*\\*"\\]$',
          'additional_redirect_urls = ["https://app.sumdoor.localhost/**"]',
        ),
      "auth.additional_redirect_urls",
    ],
    [
      "private exposed to PostgREST",
      () =>
        planted('^schemas = \\["graphql_public"\\]$', 'schemas = ["graphql_public", "private"]'),
      "api.schemas exposes the private schema",
    ],
    [
      "private exposed through a comma-separated string",
      () => planted('^schemas = \\["graphql_public"\\]$', 'schemas = "public,private"'),
      "api.schemas is not a list of strings",
    ],
    [
      "private on PostgREST's extra search path",
      () =>
        planted(
          '^extra_search_path = \\["public", "extensions"\\]$',
          'extra_search_path = ["public", "extensions", "private"]',
        ),
      "api.extra_search_path exposes the private schema",
    ],
    [
      "the extra search path as a comma-separated string",
      () =>
        planted(
          '^extra_search_path = \\["public", "extensions"\\]$',
          'extra_search_path = "public,extensions,private"',
        ),
      "api.extra_search_path is not a list of strings",
    ],
    [
      "the seed switched off",
      () => planted("^(\\[db\\.seed\\]\\n(?:#.*\\n)*)enabled = true$", "$1enabled = false"),
      "db.seed.enabled",
    ],
  ];
  for (const [name, text, problem] of reds) {
    test(`planted: ${name} reds`, () => {
      expect(checkConfig(text()).join("\n")).toContain(problem);
    });
  }
});
