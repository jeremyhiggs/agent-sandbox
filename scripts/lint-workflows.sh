#!/usr/bin/env bash
set -euo pipefail

if (($# == 0)); then
  shopt -s nullglob
  set -- .github/workflows/*.yml .github/workflows/*.yaml
fi
if (($# == 0)); then
  echo 'No workflow files found' >&2
  exit 1
fi

# Count nonblank lines in the run value, not YAML lines.
violations=$(
  for file in "$@"; do
    workflow=$(yaml --json --single --strict <"$file") || exit 1
    jq -r --arg file "$file" '
      .jobs | to_entries[] | .key as $job | (.value.steps // [] | to_entries[]) |
      select(.value | has("run")) |
      select((.value.run | split("\n") | map(select(test("\\S"))) | length) > 5) |
      "\($file):\($job) step \(.key + 1): run step exceeds five lines; move logic to a checked-in script"
    ' <<<"$workflow" || exit 1
  done
) || exit 1
if [[ -n "$violations" ]]; then
  printf '%s\n' "$violations" >&2
  exit 1
fi
