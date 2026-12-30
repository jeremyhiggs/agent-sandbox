#!/usr/bin/env bash
set -euo pipefail

usage() {
  echo "Usage: scripts/podman-security.sh {build|runtime|scan|audit|check|rex|rex-capture|rex-amber}"
}

if [[ $# == 0 || ($# == 1 && ($1 == --help || $1 == -h)) ]]; then
  usage
  exit 0
fi
if [[ $# != 1 || ! $1 =~ ^(build|runtime|scan|audit|check|rex|rex-capture|rex-amber)$ ]]; then
  usage >&2
  exit 2
fi
if [[ $(uname -s) != Linux || $UID == 0 ]]; then
  echo "Run this script on Linux as a non-root user." >&2
  exit 1
fi

cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."
root=$(pwd -P)
state="$root/.artifacts/podman-security"
umask 077
for dir in "$root/.artifacts" "$state" "$state"/{store,runroot,tmp,cache,trivy}; do
  if [[ -L $dir ]]; then
    echo "Refusing a linked verification directory: $dir" >&2
    exit 1
  fi
  mkdir -p -- "$dir"
done
exec 9<"$state"
flock -n 9 || {
  echo "Podman verification is already running in this worktree." >&2
  exit 1
}

export TMPDIR="$state/tmp" XDG_CACHE_HOME="$state/cache" TRIVY_CACHE_DIR="$state/trivy"
if [[ $1 == audit ]]; then
  exec mise run --continue-on-error audit
fi

if ! podman=$(type -P podman); then
  echo "Podman must be on PATH." >&2
  exit 1
fi
export AGENT_SANDBOX_VERIFY_PODMAN AGENT_SANDBOX_VERIFY_STATE AGENT_SANDBOX_VERIFY_RUNTIME
AGENT_SANDBOX_VERIFY_PODMAN=$podman
AGENT_SANDBOX_VERIFY_STATE=$state
AGENT_SANDBOX_VERIFY_RUNTIME=${XDG_RUNTIME_DIR:-/run/user/$UID}
shim=$(mktemp -d "$state/bin.XXXXXXXX")
trap 'rm -f -- "$shim/podman"; rmdir -- "$shim"' EXIT
cat >"$shim/podman" <<'SH'
#!/bin/sh
# Keep Podman's runtime socket paths short. Builds and exports use the worktree.
case ${2-} in
  run|start) export TMPDIR=/tmp ;;
esac
export XDG_RUNTIME_DIR="$AGENT_SANDBOX_VERIFY_RUNTIME"
exec "$AGENT_SANDBOX_VERIFY_PODMAN" \
  --root "$AGENT_SANDBOX_VERIFY_STATE/store" \
  --runroot "$AGENT_SANDBOX_VERIFY_STATE/runroot" \
  --storage-driver=overlay "$@"
SH
chmod 700 "$shim/podman"
export PATH="$shim:$PATH"

case $1 in
  build) mise run build ;;
  runtime) mise run check:image:runtime ;;
  scan) mise run scan ;;
  rex) mise exec -- node packages/rex/control-smoke.ts ;;
  rex-capture) mise run capture:rex ;;
  rex-amber) mise run test:smoke:amber ;;
  check)
    mise run build
    runtime_status=0
    scan_status=0
    mise run check:image:runtime || runtime_status=$?
    mise run scan || scan_status=$?
    if ((runtime_status != 0)); then exit "$runtime_status"; fi
    exit "$scan_status"
    ;;
esac
