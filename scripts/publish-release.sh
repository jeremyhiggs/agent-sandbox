#!/usr/bin/env bash
set -euo pipefail

: "${RELEASE_TAG:?}" "${GITHUB_SHA:?}" "${GITHUB_REPOSITORY:?}"

[[ "$RELEASE_TAG" =~ ^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$ ]] || {
  echo 'Invalid stable release tag' >&2
  exit 1
}
dist=.artifacts/release
prefix="agent-sandbox-${RELEASE_TAG#v}"
linux="$prefix-linux-x64.tar.gz"
macos="$prefix-macos-arm64.tar.gz"

verify_assets() (
  cd "$1" || exit 1
  shasum -a 256 "$linux" "$macos" | cmp - SHA256SUMS
)

assemble_assets() {
  local target source asset
  mkdir -p "$dist" || return 1
  for target in linux-x64 macos-arm64; do
    source=".artifacts/tested/agent-sandbox-$target"
    asset="$prefix-$target.tar.gz"
    (cd "$source" && shasum -a 256 "$asset" | cmp - SHA256SUMS) || return 1
    cp "$source/$asset" "$dist/$asset" || return 1
  done
  cat .artifacts/tested/agent-sandbox-{linux-x64,macos-arm64}/SHA256SUMS >"$dist/SHA256SUMS"
}

verify_tag() {
  local actual
  actual=$(gh api "repos/$GITHUB_REPOSITORY/commits/refs/tags/$RELEASE_TAG" --jq .sha) || return 1
  if [[ "$actual" != "$GITHUB_SHA" ]]; then
    echo "Tag $RELEASE_TAG points to $actual, expected $GITHUB_SHA" >&2
    return 1
  fi
}

prepare() {
  : "${GITHUB_OUTPUT:?}" "${GITHUB_EVENT_NAME:?}" "${GITHUB_REF:?}"
  [[ "$GITHUB_EVENT_NAME" == push && "$GITHUB_REF" == refs/heads/main ]] || {
    echo 'Release preparation requires a push to main' >&2
    exit 1
  }
  assemble_assets || exit 1
  verify_assets "$dist" || exit 1
  local state commit
  commit=$(git rev-parse --verify --end-of-options "$GITHUB_SHA^{commit}") || exit 1
  [[ "$commit" == "$GITHUB_SHA" ]] || exit 1
  # A non-forced push rejects a tag that points to a different commit.
  git -c credential.helper= -c 'credential.helper=!gh auth git-credential' \
    push --no-follow-tags origin "$GITHUB_SHA:refs/tags/$RELEASE_TAG" || exit 1
  verify_tag || exit 1
  if state=$(gh api "repos/$GITHUB_REPOSITORY/releases/tags/$RELEASE_TAG" --jq 'if .draft then "draft" elif .immutable then "immutable" else "published" end' 2>&1); then
    case "$state" in
      immutable) return ;;
      draft) ;;
      *)
        echo "Refusing to overwrite a published mutable release" >&2
        exit 1
        ;;
    esac
  elif [[ "$state" != *'(HTTP 404)'* ]]; then
    printf '%s\n' "$state" >&2
    exit 1
  fi
  echo 'publish=true' >>"$GITHUB_OUTPUT"
}

verify() {
  verify_tag || exit 1
  local immutable
  immutable=$(gh release view "$RELEASE_TAG" --repo "$GITHUB_REPOSITORY" --json isDraft,isImmutable --jq '.isImmutable and (.isDraft | not)')
  [[ "$immutable" == true ]] || {
    echo "Expected a published immutable release for $RELEASE_TAG" >&2
    exit 1
  }
  gh release verify "$RELEASE_TAG" --repo "$GITHUB_REPOSITORY" || exit 1
  # An immutable retry verifies the original manifest, not freshly built bytes.
  published=$(mktemp -d)
  trap 'rm -rf "$published"' EXIT
  gh release download "$RELEASE_TAG" --repo "$GITHUB_REPOSITORY" --dir "$published" --pattern "$linux" --pattern "$macos" --pattern SHA256SUMS
  verify_assets "$published" || exit 1
  if [[ "${PUBLISHED_NOW:-}" == true ]]; then
    cmp "$dist/SHA256SUMS" "$published/SHA256SUMS"
  fi
}

case "${1:-}" in
  prepare) prepare ;;
  verify) verify ;;
  *)
    echo 'Usage: publish-release.sh prepare|verify' >&2
    exit 2
    ;;
esac
