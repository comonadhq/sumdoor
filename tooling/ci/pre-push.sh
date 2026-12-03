#!/usr/bin/env bash
set -euo pipefail

zero_sha="0000000000000000000000000000000000000000"
saw_ref=false
has_non_delete=false
pair_args=""
if [ ! -t 0 ]; then
  while read -r _local_ref local_sha _remote_ref remote_sha; do
    [ -n "${local_sha:-}" ] || continue
    saw_ref=true
    if [ "$local_sha" != "$zero_sha" ]; then
      has_non_delete=true
      if [[ "$local_sha" =~ ^[0-9a-fA-F]{40}$ ]] && [[ "${remote_sha:-$zero_sha}" =~ ^[0-9a-fA-F]{40}$ ]]; then
        pair_args="${pair_args} --pair ${remote_sha:-$zero_sha}:${local_sha}"
      fi
    fi
  done
  if [ "$saw_ref" = true ] && [ "$has_non_delete" = false ]; then
    exit 0
  fi
fi

repo_root=$(git rev-parse --show-toplevel)
cd "$repo_root"

oxlint="./node_modules/.bin/oxlint"
turbo="./node_modules/.bin/turbo"
if [ ! -x "$oxlint" ] || [ ! -x "$turbo" ]; then
  printf 'pre-push: local tools are missing; run bun install first\n' >&2
  exit 1
fi

base_ref=""
if git rev-parse --verify origin/main >/dev/null 2>&1; then
  base_ref=$(git merge-base HEAD origin/main 2>/dev/null || true)
elif git rev-parse --verify main >/dev/null 2>&1; then
  base_ref=$(git merge-base HEAD main 2>/dev/null || true)
fi

run_full_typecheck=false
if [ -z "$base_ref" ]; then
  run_full_typecheck=true
else
  changed=$(git diff --name-only "$base_ref" -- package.json bun.lock turbo.json packages/tsconfig tsconfig.json 2>/dev/null || true)
  if [ -n "$changed" ]; then
    run_full_typecheck=true
  fi
fi

if [ "$run_full_typecheck" = true ]; then
  typecheck_cmd="$turbo typecheck --continue=dependencies-successful"
else
  typecheck_cmd="$turbo typecheck --continue=dependencies-successful --filter=...[$base_ref]"
fi

exec bun tooling/gates.ts \
  "commit-messages=bun tooling/ci/check-commit-messages.ts${pair_args}" \
  "format=bun fmt --check" \
  "lint=bun $oxlint --deny-warnings ." \
  "typecheck=$typecheck_cmd"
