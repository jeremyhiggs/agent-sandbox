#!/usr/bin/env bash
set -euo pipefail

if [[ "${1:-}" == notes ]]; then
  test -n "$(printf '%s' "${RELEASE_NOTES:-}" | tr -d '[:space:]')" || {
    echo 'Empty changelog entry' >&2
    exit 1
  }
  exit 0
fi

read_version() {
  case "$VERSION_FILE" in
    *.json) jq -er '.version | strings' ;;
    *) cat ;;
  esac
}

: "${BEFORE_SHA:?}" "${VERSION_FILE:?}" "${GITHUB_OUTPUT:?}"
[[ "$BEFORE_SHA" =~ ^([a-f0-9]{40}|[a-f0-9]{64})$ ]] || {
  echo 'Expected a full commit SHA' >&2
  exit 1
}
version=$(read_version <"$VERSION_FILE") || exit 1
stable='^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$'
[[ "$version" =~ $stable ]] || {
  echo 'Expected a stable X.Y.Z version' >&2
  exit 1
}
if [[ "$BEFORE_SHA" =~ ^0+$ ]]; then exit 0; fi
git cat-file -e "$BEFORE_SHA^{commit}" || exit 1
inherited=$(git ls-tree "$BEFORE_SHA" -- "$VERSION_FILE") || exit 1
if [[ -n "$inherited" ]]; then
  previous=$(git show "$BEFORE_SHA:$VERSION_FILE" | read_version) || exit 1
  [[ "$previous" =~ $stable ]] || {
    echo 'Invalid previous version' >&2
    exit 1
  }
  highest=$(printf '%s\n' "$previous" "$version" | sort -V | tail -n 1) || exit 1
  if [[ "$previous" == "$version" || "$highest" != "$version" ]]; then exit 0; fi
fi
printf 'version=%s\ntag=v%s\n' "$version" "$version" >>"$GITHUB_OUTPUT"
