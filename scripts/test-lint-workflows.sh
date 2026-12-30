#!/usr/bin/env bash
set -euo pipefail

root=$(cd "$(dirname "$0")/.." && pwd)
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

cat >"$tmp/valid.yml" <<'YAML'
jobs:
  example:
    steps:
      - run: mise run check
      - run: |
          echo 1

          echo 2
          echo 3
          echo 4
          echo 5
      - uses: actions/checkout@v6
YAML
cat >"$tmp/invalid.yaml" <<'YAML'
jobs:
  example:
    steps:
      - run: |
          echo 1
          echo 2
          echo 3
          echo 4
          echo 5
          echo 6
YAML
bash "$root/scripts/lint-workflows.sh" "$tmp/valid.yml"
if bash "$root/scripts/lint-workflows.sh" "$tmp/valid.yml" "$tmp/invalid.yaml" >"$tmp/output" 2>&1; then
  echo 'Expected excessive inline script to fail' >&2
  exit 1
fi
grep -q 'invalid.yaml:.*run step exceeds five lines' "$tmp/output"
printf 'jobs: [\n' >"$tmp/malformed.yml"
if bash "$root/scripts/lint-workflows.sh" "$tmp/malformed.yml" >"$tmp/output" 2>&1; then
  echo 'Expected malformed workflow YAML to fail' >&2
  exit 1
fi
echo 'Workflow lint tests passed'
