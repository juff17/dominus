#!/usr/bin/env bash
set -uo pipefail

out=${GITHUB_OUTPUT:-/dev/stdout}

already_tested() {
  local base head tree runs run old sha
  [[ ${EVENT:-} == pull_request && ${RUN_ATTEMPT:-} == 1 ]] || return 1
  base=$(git rev-parse --verify --quiet 'HEAD^1') && head=$(git rev-parse --verify --quiet 'HEAD^2') || return 1
  git merge-base --is-ancestor "$base" "$head" || return 1
  tree=$(git rev-parse 'HEAD^{tree}') || return 1
  runs=$(gh api --method GET "repos/$REPO/actions/workflows/tests.yml/runs" -f event=pull_request -f status=success -f "branch=$BRANCH" -F per_page=5 | jq -r '.workflow_runs[] | "\(.id) \(.head_sha)"') || return 1
  while read -r run old; do
    [[ -n $run && $old != "$head" ]] || continue
    sha=$(gh api "repos/$REPO/actions/runs/$run/jobs?per_page=100" </dev/null | jq -r '[.jobs[] | select(.name == "changes") | .steps[].name | capture("^Pipeline for (?<sha>[0-9a-f]{40})$").sha][0] // empty') || continue
    [[ -n $sha ]] && git fetch --quiet --no-tags origin "$sha" </dev/null || continue
    [[ $(git rev-parse "$sha^@") == "$base"$'\n'"$old" ]] || continue
    git merge-base --is-ancestor "$base" "$old" && continue
    [[ $(git merge-tree --write-tree "$base" "$old") == "$tree" ]] || continue
    [[ $(git rev-list --count "$base..$old") == $(git rev-list --count "$base..$head") ]] || continue
    echo "Run $run passed on this tree ($tree) before a clean rebase, so its test results stand"
    return 0
  done <<<"$runs"
  return 1
}

if already_tested; then
  echo "tested=true" >>"$out"
else
  echo "No earlier run passed on this tree, so every job runs"
  echo "tested=false" >>"$out"
fi
