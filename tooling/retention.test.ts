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
