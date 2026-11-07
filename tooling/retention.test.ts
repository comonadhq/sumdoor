import { expect, test } from "bun:test";
import { checkRetention } from "./retention";

test("[control:retention-disagrees] a valid clause with the wrong retention window fails", () => {
  const files = new Map([
    [
      "docs/PRIVACY.md",
      "## 3. Retention schedule\n| Table | Clause (rules · export) | Lands |\n|---|---|---|\n| `users` | `space_life`, delete · export | B02 |\n",
    ],
    [
      "packages/supabase/supabase/schemas/03_users.sql",
      `create table public.users (id uuid); comment on table public.users is 'User. retention: {"rules":[{"keep":"P90D","action":"delete"}],"export":true}';`,
    ],
  ]);
  expect(checkRetention(files).diagnostics).toEqual([
    "public.users: retention differs from PRIVACY.md",
  ]);
});
test("[control:retention-shape] a clause must be complete and match the schedule structurally", () => {
  const base = new Map([
    [
      "docs/PRIVACY.md",
      "## 3. Retention schedule\n| Table | Clause (rules · export) | Lands |\n|---|---|---|\n| `users` | `space_life`, delete · export | B02 |\n",
    ],
    [
      "packages/supabase/supabase/schemas/03_users.sql",
      `create table public.users (id uuid); comment on table public.users is 'User. retention: {"export":true,"rules":[{"action":"delete","keep":"space_life"}]}';`,
    ],
  ]);
  expect(checkRetention(base).diagnostics).toEqual([]);
  const invalid = new Map(base);
  invalid.set(
    "packages/supabase/supabase/schemas/03_users.sql",
    `create table public.users (id uuid); comment on table public.users is 'User. retention: {"rules":[],"export":true}';`,
  );
  expect(checkRetention(invalid).diagnostics).toEqual(["public.users: invalid retention shape"]);
  invalid.set(
    "packages/supabase/supabase/schemas/03_users.sql",
    "create table public.users (id uuid);",
  );
  expect(checkRetention(invalid).diagnostics).toEqual([
    "public.users: missing unique retention clause",
  ]);
});

test("[control:retention-schema-context] unqualified declarations and comments retain their static schema", () => {
  const privacy =
    "## 3. Retention schedule\n| Table | Clause (rules · export) | Lands |\n|---|---|---|\n| `users` | `space_life`, delete · export | B02 |\n";
  const clause =
    'User -- purpose. retention: {"rules":[{"keep":"space_life","action":"delete"}],"export":true}';
  const matched = `create table users(id uuid); comment on table users is '${clause}';`;
  const path = "packages/supabase/supabase/schemas/03_users.sql";
  for (const [sql, schedule, diagnostics, pending] of [
    [
      "set search_path=public; create table users(id uuid);",
      privacy,
      ["public.users: missing unique retention clause"],
      [],
    ],
    [`set search_path=public; ${matched}`, privacy, [], []],
    [matched, privacy, [], []],
    [`set search_path=private; ${matched}`, privacy.replace("`users`", "`private.users`"), [], []],
    [
      `set search_path='private','public'; ${matched}`,
      privacy.replace("`users`", "`private.users`"),
      [],
      [],
    ],
    [`begin; set local search_path=private; commit; ${matched}`, privacy, [], []],
    [
      `create function marker() returns void set search_path=private as $$begin return; end;$$ language plpgsql; ${matched}`,
      privacy,
      [],
      [],
    ],
    [
      "set search_path=unavailable,public; create table users(id uuid);",
      privacy,
      [`${path}: retention cannot resolve an unqualified table schema`],
      ["public.users: table not built"],
    ],
    [
      "do $$begin create table public.users(id uuid); end;$$;",
      privacy,
      [`${path}: unsupported dynamic retention statement`],
      ["public.users: table not built"],
    ],
  ] as const) {
    expect(
      checkRetention(
        new Map([
          ["docs/PRIVACY.md", schedule],
          [path, sql],
        ]),
      ),
    ).toEqual({ diagnostics, pending });
  }
});

test("[control:retention-directive-names] quoted configuration names cannot retain stale schema authority", () => {
  const privacy =
    "## 3. Retention schedule\n| Table | Clause (rules · export) | Lands |\n|---|---|---|\n| `users` | `space_life`, delete · export | B02 |\n| `private.users` | `P90D` from `created_at`, delete · export | B02 |\n";
  const life = '{"rules":[{"keep":"space_life","action":"delete"}],"export":true}';
  const timed = '{"rules":[{"keep":"P90D","from":"created_at","action":"delete"}],"export":true}';
  const path = "packages/supabase/supabase/schemas/03_users.sql";
  for (const setting of [
    "set search_path=private",
    'set "search_path"=private',
    'set "SEARCH_PATH"=private',
  ]) {
    for (const [clause, diagnostics] of [
      [life, ["private.users: retention differs from PRIVACY.md"]],
      [timed, []],
    ] as const) {
      const sql = `${setting}; create table users(id uuid); comment on table users is 'User. retention: ${clause}';`;
      expect(
        checkRetention(
          new Map([
            ["docs/PRIVACY.md", privacy],
            [path, sql],
          ]),
        ),
      ).toEqual({ diagnostics, pending: ["public.users: table not built"] });
    }
  }
  const reset = `set search_path=private; reset "search_path"; create table users(id uuid); comment on table users is 'User. retention: ${timed}';`;
  expect(
    checkRetention(
      new Map([
        ["docs/PRIVACY.md", privacy],
        [path, reset],
      ]),
    ),
  ).toEqual({
    diagnostics: [`${path}: retention cannot resolve an unqualified table schema`],
    pending: ["public.users: table not built", "private.users: table not built"],
  });
  const unrelated = `set "search_path"=private; set statement_timeout='1s'; create table users(id uuid); comment on table users is 'User. retention: ${timed}';`;
  expect(
    checkRetention(
      new Map([
        ["docs/PRIVACY.md", privacy],
        [path, unrelated],
      ]),
    ),
  ).toEqual({ diagnostics: [], pending: ["public.users: table not built"] });
});

test("[control:retention-config-effects] configuration calls cannot hide their schema effects in literal spellings", () => {
  const privacy =
    "## 3. Retention schedule\n| Table | Clause (rules · export) | Lands |\n|---|---|---|\n| `users` | `space_life`, delete · export | B02 |\n| `private.users` | `P90D` from `created_at`, delete · export | B02 |\n";
  const life = '{"rules":[{"keep":"space_life","action":"delete"}],"export":true}';
  const timed = '{"rules":[{"keep":"P90D","from":"created_at","action":"delete"}],"export":true}';
  const path = "packages/supabase/supabase/schemas/03_users.sql";
  const matched = `create table users(id uuid); comment on table users is 'User. retention: ${timed}';`;
  for (const call of [
    "set_config('search_path', 'private', false)",
    "pg_catalog.set_config($$search_path$$, 'private', false)",
    "pg_catalog.\"set_config\"($key$search_path$key$, 'private', false)",
    "pg_catalog.set_config(E'search_path', 'private', false)",
    "pg_catalog.set_config(lower('SEARCH_PATH'), 'private', false)",
  ]) {
    expect(
      checkRetention(
        new Map([
          ["docs/PRIVACY.md", privacy],
          [
            path,
            `select ${call}; create table users(id uuid); comment on table users is 'User. retention: ${life}';`,
          ],
        ]),
      ),
    ).toEqual({
      diagnostics: [`${path}: retention cannot resolve an unqualified table schema`],
      pending: ["public.users: table not built", "private.users: table not built"],
    });
  }
  expect(
    checkRetention(
      new Map([
        ["docs/PRIVACY.md", privacy],
        [
          path,
          `create materialized view marker as select pg_catalog.set_config($$search_path$$, 'private', false); create table users(id uuid); comment on table users is 'User. retention: ${life}';`,
        ],
      ]),
    ),
  ).toEqual({
    diagnostics: [`${path}: retention cannot resolve an unqualified table schema`],
    pending: ["public.users: table not built", "private.users: table not built"],
  });
  for (const harmless of [
    "select set_config('statement_timeout', '1s', false)",
    "select $$set_config('search_path', 'public', false)$$",
    "create function marker() returns void as $$begin perform set_config('search_path', 'public', false); end;$$ language plpgsql",
  ]) {
    expect(
      checkRetention(
        new Map([
          ["docs/PRIVACY.md", privacy],
          [path, `set search_path=private; ${harmless}; ${matched}`],
        ]),
      ),
    ).toEqual({ diagnostics: [], pending: ["public.users: table not built"] });
  }
  expect(
    checkRetention(
      new Map([
        ["docs/PRIVACY.md", privacy],
        [
          path,
          `do $$begin perform set_config('search_path', 'private', false); end;$$; ${matched}`,
        ],
      ]),
    ),
  ).toEqual({
    diagnostics: [`${path}: retention cannot resolve an unqualified table schema`],
    pending: ["public.users: table not built", "private.users: table not built"],
  });
});

test("[control:retention-discard] session resets cannot retain stale schema authority", () => {
  const privacy =
    "## 3. Retention schedule\n| Table | Clause (rules · export) | Lands |\n|---|---|---|\n| `users` | `space_life`, delete · export | B02 |\n| `private.users` | `P90D` from `created_at`, delete · export | B02 |\n";
  const timed = '{"rules":[{"keep":"P90D","from":"created_at","action":"delete"}],"export":true}';
  const path = "packages/supabase/supabase/schemas/03_users.sql";
  const matched = `create table users(id uuid); comment on table users is 'User. retention: ${timed}';`;
  for (const reset of ["discard all", "DiScArD /* context */ ALL", "discard unsupported"]) {
    expect(
      checkRetention(
        new Map([
          ["docs/PRIVACY.md", privacy],
          [path, `set search_path=private; ${reset}; ${matched}`],
        ]),
      ),
    ).toEqual({
      diagnostics: [`${path}: retention cannot resolve an unqualified table schema`],
      pending: ["public.users: table not built", "private.users: table not built"],
    });
  }
  for (const unrelated of [
    "discard plans",
    "discard sequences",
    "discard temp",
    "discard temporary",
    "select $$discard all$$",
  ]) {
    expect(
      checkRetention(
        new Map([
          ["docs/PRIVACY.md", privacy],
          [path, `set search_path=private; ${unrelated}; ${matched}`],
        ]),
      ),
    ).toEqual({ diagnostics: [], pending: ["public.users: table not built"] });
  }
});

test("[control:retention-transaction-chain] local schema follows the chained transaction and end outcome", () => {
  const path = "packages/supabase/supabase/schemas/03_users.sql";
  const privacy =
    "## 3. Retention schedule\n| Table | Clause (rules · export) | Lands |\n|---|---|---|\n| `users` | `space_life`, delete · export | B02 |\n| `private.users` | `P90D` from `created_at`, delete · export | B02 |\n";
  const life = '{"rules":[{"keep":"space_life","action":"delete"}],"export":true}';
  const timed = '{"rules":[{"keep":"P90D","from":"created_at","action":"delete"}],"export":true}';
  for (const [prefix, clause, schema, refused] of [
    ["begin; commit and chain; set local search_path=private;", life, "private", true],
    ["begin; commit and chain; set local search_path=private;", timed, "private", false],
    ["begin; set search_path=private; rollback and chain;", life, "public", false],
    ["begin; set search_path=private; commit and chain;", timed, "private", false],
    ["begin; end work and chain; set local search_path=private;", life, "private", true],
    ["begin; set search_path=private; abort transaction and chain;", life, "public", false],
    ["begin; commit and no chain;", life, "public", false],
    ["begin; commit and no chain; set local search_path=private;", life, undefined, true],
    ["select 'commit and chain';", life, "public", false],
    ["begin; set local search_path=private; begin;", timed, "private", false],
    [
      "begin; CoMmIt /* marker */ TrAnSaCtIoN aNd ChAiN; set local search_path=private;",
      life,
      "private",
      true,
    ],
    ["begin; savepoint selected; set local search_path=private;", life, undefined, true],
  ] as const) {
    const sql = `${prefix} create table users(id uuid); comment on table users is 'User. retention: ${clause}'; commit;`;
    expect(
      checkRetention(
        new Map([
          ["docs/PRIVACY.md", privacy],
          [path, sql],
        ]),
      ),
    ).toEqual({
      diagnostics:
        schema === undefined
          ? [`${path}: retention cannot resolve an unqualified table schema`]
          : refused
            ? [`${schema}.users: retention differs from PRIVACY.md`]
            : [],
      pending:
        schema === undefined
          ? ["public.users: table not built", "private.users: table not built"]
          : [`${schema === "private" ? "public" : "private"}.users: table not built`],
    });
  }
});

test("[control:retention-session-snapshot] current settings do not establish an unproved rollback snapshot", () => {
  const path = "packages/supabase/supabase/schemas/03_users.sql";
  const privacy =
    "## 3. Retention schedule\n| Table | Clause (rules · export) | Lands |\n|---|---|---|\n| `users` | `space_life`, delete · export | B02 |\n| `private.users` | `P90D` from `created_at`, delete · export | B02 |\n";
  const life = '{"rules":[{"keep":"space_life","action":"delete"}],"export":true}';
  const timed = '{"rules":[{"keep":"P90D","from":"created_at","action":"delete"}],"export":true}';
  for (const [prefix, schema, clause, mismatch] of [
    ["begin; commit; set search_path=private; rollback;", undefined, timed, false],
    ["set search_path=private; begin; rollback;", undefined, timed, false],
    ["begin; commit; set local search_path=private; begin;", undefined, life, false],
    ["set search_path=private; begin;", "private", timed, false],
    ["set search_path=private; commit; begin; rollback;", "private", timed, false],
    ["begin; set search_path=private; rollback;", "public", life, false],
    ["begin; set search_path=private; rollback;", "public", timed, true],
    ["begin; set search_path=private; commit;", "private", timed, false],
    ["begin; set local search_path=private; savepoint selected; begin;", undefined, life, false],
  ] as const) {
    const sql = `${prefix} create table users(id uuid, created_at timestamptz); comment on table users is 'User. retention: ${clause}';`;
    expect(
      checkRetention(
        new Map([
          ["docs/PRIVACY.md", privacy],
          [path, sql],
        ]),
      ),
    ).toEqual({
      diagnostics:
        schema === undefined
          ? [`${path}: retention cannot resolve an unqualified table schema`]
          : mismatch
            ? [`${schema}.users: retention differs from PRIVACY.md`]
            : [],
      pending:
        schema === undefined
          ? ["public.users: table not built", "private.users: table not built"]
          : [`${schema === "private" ? "public" : "private"}.users: table not built`],
    });
  }
});

test("[control:retention-parameter-boundary] unsupported parameter syntax cannot become an unrelated name prefix", () => {
  const path = "packages/supabase/supabase/schemas/03_users.sql";
  const privacy =
    "## 3. Retention schedule\n| Table | Clause (rules · export) | Lands |\n|---|---|---|\n| `users` | `space_life`, delete · export | B02 |\n| `private.users` | `P90D` from `created_at`, delete · export | B02 |\n";
  const life = '{"rules":[{"keep":"space_life","action":"delete"}],"export":true}';
  const timed = '{"rules":[{"keep":"P90D","from":"created_at","action":"delete"}],"export":true}';
  for (const [setting, schema, clause, mismatch] of [
    ['set "search_path"=private;', "private", life, true],
    ['set "search_path"=private;', "private", timed, false],
    ['set U&"search_path"=private;', undefined, life, false],
    ['set local U&"search_path"=private;', undefined, life, false],
    ['set session U&"search_path"=private;', undefined, life, false],
    [String.raw`set U&"s\0065arch_path"=private;`, undefined, life, false],
    [String.raw`set U&"s!0065arch_path" UESCAPE '!'=private;`, undefined, life, false],
    [`set application_name=U&'marker';`, "public", life, false],
    [`set "search_path"TO'private';`, "private", timed, false],
    [`set schema'private';`, "private", timed, false],
  ] as const) {
    const sql = `begin; ${setting} create table users(id uuid, created_at timestamptz); comment on table users is 'User. retention: ${clause}'; rollback;`;
    expect(
      checkRetention(
        new Map([
          ["docs/PRIVACY.md", privacy],
          [path, sql],
        ]),
      ),
    ).toEqual({
      diagnostics:
        schema === undefined
          ? [`${path}: retention cannot resolve an unqualified table schema`]
          : mismatch
            ? [`${schema}.users: retention differs from PRIVACY.md`]
            : [],
      pending:
        schema === undefined
          ? ["public.users: table not built", "private.users: table not built"]
          : [`${schema === "private" ? "public" : "private"}.users: table not built`],
    });
  }
});

test("[control:retention-objects-projection] complete schedules preserve required object deletion", () => {
  const schedule = "P7D from `created_at`, delete with `objects` = `path` · no export";
  const mismatch = "public.exports: retention differs from PRIVACY.md";
  for (const [cell, objects, diagnostics] of [
    [schedule, "path", []],
    [schedule, undefined, [mismatch]],
    [schedule, "other_path", [mismatch]],
    [
      "P7D from `created_at`, delete with missing_rule · no export",
      undefined,
      [
        "public.exports: unsupported PRIVACY.md clause: P7D from `created_at`, delete with missing_rule · no export",
      ],
    ],
  ] as const) {
    const rule = {
      keep: "P7D",
      from: "created_at",
      action: "delete",
      ...(objects === undefined ? {} : { objects }),
    };
    const privacy =
      "## 3. Retention schedule\n| Table | Clause | Lands |\n|---|---|---|\n| `exports` | " +
      cell +
      " | B09/S7 |\n";
    const sql =
      "create table public.exports(created_at timestamptz,path text);comment on table public.exports is 'Synthetic export. retention: " +
      JSON.stringify({ rules: [rule], export: false }) +
      "';";
    expect(
      checkRetention(
        new Map([
          ["docs/PRIVACY.md", privacy],
          ["packages/supabase/supabase/schemas/10_probe.sql", sql],
        ]),
      ),
    ).toEqual({ diagnostics: [...diagnostics], pending: [] });
  }
});
