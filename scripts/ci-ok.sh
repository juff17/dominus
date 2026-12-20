#!/usr/bin/env bash
set -euo pipefail

bad=$(jq -r 'to_entries[] | select(.value.result != "success" and .value.result != "skipped") | "\(.key): \(.value.result)"' <<<"$NEEDS")
if [[ -n $bad ]]; then
  echo "These jobs stop the merge:"
  echo "$bad"
  exit 1
fi
echo "Every job passed, or was skipped because nothing it covers changed."
