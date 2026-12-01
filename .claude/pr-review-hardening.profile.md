# PR review hardening profile

Settings for the PR review hardening loop in this repo. The loop reads the YAML block below. Its schema is in the astack plugin's `pr-review-hardening` skill, `references/profile.md`.

```yaml
version: 1
base:
  default: main
  from_pr: true
  sync: merge
iterations:
  min: 2
  max: 2
after_create_pr: harden
push: each-commit
guardrails:
  - Bun-only execution unless a repository script requires another runtime.
  - Biome, not eslint.
  - Every PR runs this loop before it merges, and the owner does not review PRs (DZ-87).
gates:
  - name: typecheck
    command: bun run typecheck
    tools: &check-tools
      bun: "1.4.2"
      supabase: "2.117.0"
    rewrites: []
    env: []
    requires: []
    setup: []
    when_changed: []
    ci_env:
      - &turbo-telemetry
        name: TURBO_TELEMETRY_DISABLED
        value: "1"
      - &next-telemetry
        name: NEXT_TELEMETRY_DISABLED
        value: "1"
      - &turbo-force
        name: TURBO_FORCE
        value: "true"
        why: turbo replays a cached green when a change misses the hash of a task. CI has no turbo cache, so the gate runs each task fresh, as bun run lint does with --force.
    after: []
  - name: change-proof
    command: astack check proof
    optional: false
    tools: *check-tools
    rewrites: []
    env: []
    requires:
      - name: Java 17 or later and the published proof CLI
        check: java -version
        on_missing: stop
    setup: []
    when_changed: []
    ci_env:
      - *turbo-telemetry
      - *next-telemetry
    after: []
  - name: lint
    command: bun run lint
    tools: *check-tools
    rewrites: []
    env: []
    requires: []
    setup: []
    when_changed: []
    ci_env: &check-env
      - *turbo-telemetry
      - *next-telemetry
    after: []
  - name: test-inventory
    command: |
      set -eo pipefail
      RUNNER_TEMP="$(mktemp -d)"
      ./node_modules/.bin/turbo run test --dry=json > "$RUNNER_TEMP/test-tasks.json"
      : > "$RUNNER_TEMP/test-dirs"
      for dir in $(jq -r '.tasks[].directory' "$RUNNER_TEMP/test-tasks.json"); do
        if [ -n "$(jq -r '.scripts.test // empty' "$dir/package.json")" ]; then
          echo "$dir" >> "$RUNNER_TEMP/test-dirs"
        fi
      done
      status=0
      if [ ! -s "$RUNNER_TEMP/test-dirs" ]; then
        echo "::error::turbo test runs no task: no package declares a test script"
        status=1
      fi
      git ls-files -- '*.test.ts' '*.test.tsx' '*.test.mts' '*.test.cts' '*.test.js' '*.test.jsx' '*.test.mjs' '*.test.cjs' \
        '*_test.ts' '*_test.tsx' '*_test.mts' '*_test.cts' '*_test.js' '*_test.jsx' '*_test.mjs' '*_test.cjs' \
        > "$RUNNER_TEMP/test-files"
      while IFS= read -r file; do
        covered=0
        while IFS= read -r dir; do
          case "$file" in "$dir"/*) covered=1 ;; esac
        done < "$RUNNER_TEMP/test-dirs"
        if [ "$covered" -eq 0 ]; then
          echo "::error file=$file::$file is a test file no turbo test task runs: it is in no workspace package, or its package declares no test script"
          status=1
        fi
      done < "$RUNNER_TEMP/test-files"
      exit "$status"
    tools: *check-tools
    rewrites: []
    env: []
    requires:
      - name: jq on the PATH
        check: command -v jq
        on_missing: stop
    setup: []
    when_changed: []
    ci_env: *check-env
    after: []
  - name: build
    command: bun run build
    tools: *check-tools
    rewrites: []
    env: []
    requires: []
    setup: []
    when_changed: []
    ci_env: &forced-env
      - *turbo-telemetry
      - *next-telemetry
      - *turbo-force
    after: []
  - name: biome
    command: ./node_modules/.bin/biome ci .
    tools: {}
    rewrites: []
    env: []
    requires: []
    setup: []
    when_changed: []
    ci_env: []
    after: []
  - name: never-build
    command: bun tooling/never-build.ts
    tools:
      bun: "1.4.2"
    rewrites: []
    env: []
    requires: []
    setup: []
    when_changed: []
    ci_env: []
    after: []
  - name: never-name
    command: bun tooling/never-name.ts
    tools:
      bun: "1.4.2"
    rewrites: []
    env: []
    requires: []
    setup: []
    when_changed: []
    ci_env: []
    after: []
  - name: licenses
    command: bun tooling/licenses.ts --check
    tools:
      bun: "1.4.2"
    rewrites: []
    env: []
    requires: []
    setup: []
    when_changed: []
    ci_env: []
    after: []
  - name: db-reset
    command: astack stack start packages/supabase/supabase --watch packages/supabase/supabase/config.toml --run "cd packages/supabase && supabase db reset"
    tools: *check-tools
    rewrites: []
    env: []
    requires:
      - &local-db
        name: local Postgres of packages/supabase on port 54822, started through astack stack start, which records the files of its config
        check: pg_isready -q -h 127.0.0.1 -p 54822
        start: astack stack start packages/supabase/supabase --watch packages/supabase/supabase/config.toml --run "cd packages/supabase && supabase db start"
        on_missing: start
      - &stack-config
        name: a local database that started with the packages/supabase/supabase/config.toml of this checkout, because the database keeps the config of its start and every worktree shares it
        check: astack check stack-config packages/supabase/supabase --watch packages/supabase/supabase/config.toml --restart "cd packages/supabase && supabase stop && supabase db start"
        on_missing: stop
    setup: []
    when_changed: []
    ci_env: *check-env
    after: []
    side_effects: Starts the local database when it is down, and records the files of its config and its containers in the astack folder of the git folder of the clone. Resets the database from the migrations and the seed. The reset replaces the container of the database, so the gate records the new container. It writes no tracked file.
  - name: suite
    command: bun run test
    tools: *check-tools
    rewrites: []
    env: []
    requires:
      - *local-db
      - *stack-config
    setup: []
    when_changed: []
    ci_env: *forced-env
    after: []
    side_effects: Starts the local database when it is down, and records the files of its config and its containers in the astack folder of the git folder of the clone. The packages/db round trips and the schema:drift leg run against it, right after the reset, as in CI.
  - name: runtime-roles
    command: |
      set -eo pipefail
      psql "postgresql://sumdoor_api:sumdoor_api@127.0.0.1:54822/postgres" -v ON_ERROR_STOP=1 \
        -c 'begin; set local role authenticated; commit;' \
        -c 'begin; set local role sumdoor_service; commit;'
      jobs="postgresql://sumdoor_jobs:sumdoor_jobs@127.0.0.1:54822/postgres"
      psql "$jobs" -v ON_ERROR_STOP=1 -c 'select 1' >/dev/null
      if out=$(psql "$jobs" -v ON_ERROR_STOP=1 -c 'set role sumdoor_service' 2>&1); then
        echo "sumdoor_jobs must not reach sumdoor_service"; exit 1
      fi
      grep -q 'permission denied to set role "sumdoor_service"' <<<"$out" || { echo "sumdoor_jobs: unexpected failure: $out"; exit 1; }
    tools: *check-tools
    rewrites: []
    env: []
    requires:
      - *local-db
      - *stack-config
      - &psql
        name: psql on the PATH
        check: command -v psql
        on_missing: stop
    setup: []
    when_changed: []
    ci_env: *check-env
    after: []
    side_effects: Starts the local database when it is down, and records the files of its config and its containers in the astack folder of the git folder of the clone.
  - name: seed-replay
    command: |
      set -eo pipefail
      cd packages/supabase
      db="postgresql://postgres:postgres@127.0.0.1:54822/postgres"
      state=$(cat <<'SQL'
      select md5(coalesce(string_agg(line, E'\n' order by line), '')) from (
        select 'auth.users ' || id || ' ' || email from auth.users
        union all
        select 'auth.identities ' || user_id || ' ' || provider || ' ' || provider_id from auth.identities
        union all
        select 'users ' || (to_jsonb(u) - 'updated_at')::text from public.users u
        union all
        select 'spaces ' || (to_jsonb(s) - 'updated_at')::text from public.spaces s
      ) seeded (line);
      SQL
      )
      before=$(psql "$db" -X -At -v ON_ERROR_STOP=1 -c "$state")
      psql "$db" -X -q -v ON_ERROR_STOP=1 -f supabase/seed.sql
      after=$(psql "$db" -X -At -v ON_ERROR_STOP=1 -c "$state")
      if [ -z "$before" ] || [ "$before" != "$after" ]; then
        echo "seed.sql changed rows on its second run"; exit 1
      fi
    tools: *check-tools
    rewrites: []
    env: []
    requires:
      - *local-db
      - *stack-config
      - *psql
    setup: []
    when_changed: []
    ci_env: *check-env
    after: []
    side_effects: Starts the local database when it is down, and records the files of its config and its containers in the astack folder of the git folder of the clone. Runs supabase/seed.sql on it a second time. It writes no tracked file.
test:
  name: pgtap
  command: cd packages/supabase && supabase test db
  tools: *check-tools
  rewrites: []
  env: []
  requires:
    - *local-db
    - *stack-config
  setup: []
  when_changed: []
  ci_env: *check-env
  after: []
  side_effects: Starts the local database when it is down, and records the files of its config and its containers in the astack folder of the git folder of the clone.
metrics:
  command: bun tooling/pr-metrics.ts
  never_increase:
    - nonConstAsCasts
    - angleBracketCasts
    - nonNullAssertions
    - explicitAny
    - doubleCastsViaUnknown
    - suppressionComments
type_coverage: null
typescript:
  rules: true
  boundary_cast_marker: null
reviewers:
  select: all
  agents:
    - code-reviewer
    - silent-failure-hunter
    - pr-test-analyzer
    - comment-analyzer
    - type-design-analyzer
  checklists:
    - path: REVIEW.md
      use: The checklist for the PR's kind (sections 1 and 2) and the cross-cutting checks (section 4). A concrete violation the reviewers miss is still a finding.
    - path: AGENTS.md
      use: Section 6, the standing rules.
  notes: []
test_adequacy: control-per-clause
ledger:
  carry_over: true
prepasses:
  - name: contract-coverage
    when: The PR's substance is gates, parsers or SQL policies.
    sources:
      - The ADRs the PR implements.
      - The block brief.
comments:
  keep_patterns:
    - '\bADR \d{4}\b'
    - '^Source: \S'
    - '^-- Context: [A-Z][a-z]+(?: & [A-Z][a-z]+)?(?: \((?:shared kernel|vault|media, pr-screenshots|identity & tenancy|superadmin)\))?(?: · [A-Z][a-z]+(?: & [A-Z][a-z]+)?(?: \((?:shared kernel|vault|media, pr-screenshots|identity & tenancy|superadmin)\))?)* · Block: B\d{2}[a-z]?(?:/S\d+[a-z]?)? · Band: \d{2}–\d{2}(?: \(spine\)| · step \d+ \((?:migration|vocabulary|service|door|activity|job|UI|seed|tests|screenshots|persona review|docs)\))?(?: · Hand-written from schemas/\d{2}_[a-z0-9_]+\.sql(?: and schemas/\d{2}_[a-z0-9_]+\.sql)*)?$'
    - '^-- stack lane: (?:a|b|c|ops)$'
    - '^TODO\(B\d{2}[a-z]?/S\d+[a-z]?\)(?:: (?<rest>\S.*))?$'
forbidden:
  commands:
    - "\\bgit rebase\\b"
    - "\\bgit push\\b.*(--force|\\s-f\\b)"
    - "\\bgh pr merge\\b.*--admin"
    - "^bun (run )?format\\b"
  paths:
    - bun.lock
    - packages/supabase/supabase/migrations/**
    - .github/workflows/**
conventions:
  branch:
    create: alex/s0-<slug>
    pattern: "^alex/(b\\d+[a-z]?-s\\d+[a-z]?|s0)-[a-z0-9-]+$"
  commit:
    subject: "fix(review): <finding-id> <short factual summary>"
    trailers:
      - Claude-Session
  pr:
    title: "B<nn>/S<n> — <what becomes true>"
    body_first_line: "Part of #<issue>"
    forbidden_body_words:
      - Closes
      - Fixes
      - Resolves
  ticket:
    key_pattern: "#\\d+"
proof:
  pr_comment:
    heading: "## Hardening <n>"
    extra:
      - Each licence EXCEPTIONS row approved in this iteration, with each package named and its reason (ADR 0024).
  on_unclean:
    draft: true
    label: hardening-blocked
    post_to:
      - pr
      - issue
threads:
  answer: true
merge:
  after_clean_stop: merge
  command: gh pr merge <pr> --squash --match-head-commit <head-sha> --subject "<pr-title> (#<pr>)" --body-file <squash-body>
  conditions:
    - Every merge condition in REVIEW.md section 6, checked against GitHub and git with the evidence printed. That includes the clean stop, and the exact-tree rule, which needs the check job of CI green on the exact head SHA.
    - 'The squash commit names only Sumdoor. `<pr-title>` is the title of the PR. `<squash-body>` is a new file outside the clone. It holds the line "Hardened with pr-review-hardening (DZ-87): clean final gate after <n> iterations. Part of #<issue>.", an empty line, and the trailers of the session. The subject and the file name no other codebase.'
    - 'The commit messages of the branch, the PR title and the PR body name no agent tooling (ADR 0025). Print `git log --format=%B origin/<base>..<head-sha>`, with the base branch of the PR as `<base>`. Also print the PR title and the PR body that the check of REVIEW.md section 6 reads. Stop when one of them holds, in any case, a substring that `neutral.deny` of `.astack/profile.json` lists. A plain Sumdoor word, such as a cash flow or a list cursor, is not a name of the agent tooling.'
```

## Where the values come from

- The previous `.claude/skills/pr-review-hardening/SKILL.md` and its Sumdoor rules (DZ-87) set these values:
  - the stacked-PR base from `gh pr view --json baseRefName`, and at least two iterations;
  - the five review agents in parallel over the diff from the base, with `code-simplifier` left out;
  - `REVIEW.md` and `AGENTS.md` section 6 as blocking checklists, and the rule for what blocks;
  - the ledger carried across runs, test adequacy per clause and the contract-coverage pass;
  - review-bot threads as a merge condition, and fix commits pushed to the PR's branch;
  - a merge of the base in place of a rebase, and the merge after a clean stop.
- The gates mirror the one blocking job of `.github/workflows/check.yml`. The project config of the plugin's source repo maps it to the gates. Its CI check refuses this profile when a step of the job has no gate.
  - The job runs typecheck, lint, the test inventory and the build. Then it resets the database and runs the test suite, the runtime role switch, the seed replay and the pgTAP suite. The gates run the same commands in the same order. The `suite` gate runs `bun run test` right after the reset, and the pgTAP suite is the test gate, because the loop runs the test gate last. A row that the suite commits then reaches the seed replay and pgTAP, as in CI.
  - The three inline scripts run under `set -eo pipefail`, as the bash of the runner does. The test inventory gets a new temporary `RUNNER_TEMP`.
  - The database gates and the test suite need the local Postgres of `packages/supabase` on port 54822. The run starts it with `supabase db start` through `astack stack start` when it is down. It never skips a gate.
  - CI starts its database from the `config.toml` of the PR. The database of `packages/supabase` keeps the config of its start, and every worktree shares it. So `astack stack start` records the files of the checkout that started it. Each database gate runs `astack check stack-config` first. It stops when the `config.toml` of this checkout differs from that record, or when the database has no record. The stop prints the restart command for the owner. The `db-reset` gate runs `supabase db reset` through `astack stack start` too. The reset replaces the one container of the database, so without a new record each later database gate stops at its config check.
  - CI sets up the bun of the `packageManager` field of `package.json`, 1.4.2, and pins Supabase CLI 2.117.0. The `tools` of each gate of the job record these pins, and the run gets each version through bunx. When bunx cannot get a version, the gate runs the local version, and the report names the difference as a note. CI runs the pinned versions, and CI gates the merge. So a local run with a version note is advisory for that tool.
  - The typecheck, build and suite gates set `TURBO_FORCE=true`. turbo replays a cached green when a change misses the hash of a task, and CI has no turbo cache. `bun run lint` passes `--force` itself.
  - Each gate runs with `CI=true`, as each step on the runner does. The gates of the job also export the two `env` values of the workflow, `TURBO_TELEMETRY_DISABLED=1` and `NEXT_TELEMETRY_DISABLED=1`. The other gates are not in CI, so their `ci_env` is empty.
  - No code or script of the repo reads `CI`, `GITHUB_ACTIONS` or another variable of the runner, so `CI=true` changes no check (read on 2026-10-17). The root lint `lint:root` passes `--error-on-warnings`, so a Biome warning fails the lint gate here and in CI.
- The previous copy's gates stay too: the pinned Biome binary (`AGENTS.md` section 9) and the never-build, never-name and licenses legs. Each of these scripts is on `main` since PR #238, and the run merges the base into the branch. So no gate is optional.
- The metrics command is `tooling/pr-metrics.ts`, which counts through `oxc-parser` and exits 2 when a file does not parse.
- The merge command is the W0 merge of `docs/product/sessions.md` section 0. It sets the subject and the body of the squash commit, because the repo default copies the commit messages of the branch.
- A merge condition reads each commit message of the branch, the PR title and the PR body for denied substrings. Apply writes them into `neutral.deny` of `.astack/profile.json`. ADR 0025 keeps each of them Sumdoor-only, and no hook of the plugin reads them.
- The `## Hardening <n>` comment, the unclean-stop handling and the licence approval line come from `REVIEW.md` sections 0 and 6. The merge conditions stay in `REVIEW.md` section 6, the one place they are written.
- The branch, title and body conventions come from `REVIEW.md` section 0 (D55).

## What changed from the previous copy

- The comment gate runs every iteration, and its findings block.
- The cap is 2 iterations, the owner's standing limit for a hardening run. `after_create_pr: harden` runs one hardening run right after "create pr".
- A remaining cast no longer gets a `// BOUNDARY-CAST:` comment. Its reason goes in the commit body.
- The ledger has a fixed home inside the clone's git directory, so it carries across runs without a path passed by hand.
- The gates run in the order of the CI job. Before, the loop ran `bun run test` last, after pgTAP and the seed replay, so a row that the suite commits never reached them.
- The gates run the bun and Supabase CLI versions that CI pins.
- The lint, test inventory, build, runtime role and seed replay checks of CI are gates now. The database reset and the pgTAP suite run on every PR, as in CI, not only when `packages/supabase/` changes. A run cannot stop clean while one of these CI checks fails.
- The database gates compare the files that the database read at its start with the files of this checkout. Before, a database that another worktree started with another config passed.

## Known problems at capture

- astack has no record of a database that started before this change. So each database gate stops at the config prerequisite until the owner runs the `astack stack start` command that the check prints.
- The prerequisites of the database gates and the test gate run the astack CLI. A session without the astack CLI stops at those prerequisites, so it cannot stop clean.
- When B03/S5 lands `tooling/merge/safe-merge.sh`, set `merge.command` to that script in the astack source of this profile. Keep the same subject and body. Then run apply with `--update`.

## Decided

- ADR citations stay. The keep pattern `\bADR \d{4}\b` keeps a comment that cites one, such as `ADR 0001`, with or without a decision number after it.
- `Source:` lines stay. The keep pattern `^Source: \S` keeps a one-line `// Source: D41` comment that `REVIEW.md` and `AGENTS.md` ask for on a constant. A keep pattern keeps a comment only inside the 2-line limit.
- Cast justifications: the `// BOUNDARY-CAST:` comment form is gone. Only the replaced copy of the skill required it, and the astack type hook now denies a new cast. The reason for a cast that stays goes in the commit body.
- The context header stays (ADR 0025). The pattern that starts with `^-- Context: ` keeps one SQL line in the form of `REVIEW.md` section 2.1. The line holds the context names, `Block: B<nn>` with an optional session, and `Band: NN–NN`. A context name can carry one qualifier of `docs/product/domain/context-map.md`: `(shared kernel)`, `(vault)`, `(media, pr-screenshots)`, `(identity & tenancy)` or `(superadmin)`. A `(spine)` tail, a `· step <n> (<step>)` tail with a step name of `docs/product/sessions.md` section 4 and a `· Hand-written from schemas/NN_<name>.sql` claim can follow. No other text after the band matches. The pattern starts with the SQL comment marker, so it keeps no TypeScript comment.
- The header of the stack lane stays. The pattern `^-- stack lane: (?:a|b|c|ops)$` keeps the first line of a migration, with the lane keys of `tooling/supabase-layout.test.ts`.
- A new migration opens with 2 lines: `-- stack lane: <key>` and its context header. When the migration comes from schema files, the context header ends with the `Hand-written from` claim. `tooling/supabase-layout.test.ts` reads the lane, the context and the claim from the first comment block of the file. Prose that followed such a header goes to the brief, an ADR or a name.
- A keep pattern keeps only the lines that it matches. The comment hook still denies a provenance, narration or commented-out-code line beside them.
- A header on `main` keeps its shape until an edit changes it. Then it takes the 2-line shape. The hook denies such an edit only when the old lines that stay fit in 2 lines. Otherwise it adds a note, so review holds that case.
- The session TODO stays. The pattern `^TODO\(B\d{2}[a-z]?/S\d+[a-z]?\)(?:: (?<rest>\S.*))?$` keeps a `// TODO(B<nn>/S<m>)` comment that names the session of a stub, as `docs/product/programme.md` section 7 and `docs/product/sessions.md` section 7 ask. The comment hook reads the task text after the colon, the `rest` group, as a free line. So it denies provenance or narration there.

## Open decisions

- The database reset gate resets the default local stack in `packages/supabase`. On a machine that runs lane stacks, `--workdir .stack/<lane>` targets the lane's own stack instead.
- A merge started from a subagent was refused by the permission check once, so run the merge step from the main session.
