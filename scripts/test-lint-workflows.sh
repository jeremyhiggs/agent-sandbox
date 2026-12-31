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

workflow=$(yaml --json --single --strict <"$root/.github/workflows/ci.yml")
approval=$(jq -er '.jobs."approve-verification".steps[0].run' <<<"$workflow")
readiness=$(jq -er '.jobs."pr-readiness".steps[0].run' <<<"$workflow")

cat >"$tmp/curl" <<'SH'
#!/usr/bin/env bash
[[ ${!#} == https://api.github.com/repos/example/project/actions/runs/42/approvals ]] || exit 9
printf '%s\n' "$APPROVALS"
exit "${CURL_EXIT:-0}"
SH
chmod +x "$tmp/curl"

test_approval() {
  PATH="$tmp:$PATH" GITHUB_API_URL=https://api.github.com GITHUB_REPOSITORY=example/project \
    GITHUB_RUN_ID=42 GH_TOKEN=fixture APPROVALS="$1" CURL_EXIT="${2:-0}" \
    bash -eo pipefail -c "$approval"
}

require_rejection() {
  if "$@" >"$tmp/output" 2>&1; then
    echo "Expected $1 to fail" >&2
    exit 1
  fi
}

approved='{"state":"approved","environments":[{"name":"pre-merge-verification"}]}'
test_approval "[$approved]" >/dev/null
require_rejection test_approval '[]'
require_rejection test_approval '[{"state":"rejected","environments":[{"name":"pre-merge-verification"}]}]'
require_rejection test_approval '[{"state":"approved","environments":[{"name":"production"}]}]'
require_rejection test_approval "{\"approval\":$approved}"
require_rejection test_approval '<invalid JSON>'
require_rejection test_approval "[$approved]" 22

test_readiness() {
  RESULTS="$1" bash -eo pipefail -c "$readiness"
}

test_readiness '["success","success","success","success","success","success"]' >/dev/null
require_rejection test_readiness '["success","success","success","success","success"]'
require_rejection test_readiness '{"a":"success","b":"success","c":"success","d":"success","e":"success","f":"success"}'
for result in failure skipped cancelled; do
  require_rejection test_readiness "[\"success\",\"success\",\"success\",\"success\",\"success\",\"$result\"]"
done
echo 'Pre-merge approval and readiness tests passed'
