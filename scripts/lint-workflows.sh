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
violations=$(yq -N -r '
  .jobs[].steps[]? | select(has("run")) |
  select((.run | split("\n") | map(select(test("\\S"))) | length) > 5) |
  filename + ":" + (.run | line | tostring) + ": run step exceeds five lines; move logic to a checked-in script"
' "$@") || exit 1
if [[ -n "$violations" ]]; then
  printf '%s\n' "$violations" >&2
  exit 1
fi
