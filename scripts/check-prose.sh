#!/usr/bin/env bash
set -euo pipefail

# Pin styles and grammars to verified release archives, including Std, which Direct uses.
cache=.artifacts/vale
mkdir -p "$cache/archives"
scratch=$(mktemp -d "$cache/sync.XXXXXX")
trap 'rm -rf "$scratch"' EXIT
mkdir -p "$scratch/styles/config/views"
while read -r digest url; do
  archive="$cache/archives/${url##*/}"
  if [[ ! -f "$archive" ]]; then
    curl -fsSL "$url" -o "$scratch/${url##*/}"
    printf '%s  %s\n' "$digest" "$scratch/${url##*/}" | shasum -a 256 -c -
    mv "$scratch/${url##*/}" "$archive"
  fi
  printf '%s  %s\n' "$digest" "$archive" | shasum -a 256 -c -
  unzip -q "$archive" -d "$scratch"
  package="$scratch/$(basename "$archive" .zip)"
  if [[ -d "$package/styles" ]]; then
    cp -R "$package/styles/." "$scratch/styles/"
  else
    cp -R "$package" "$scratch/styles/"
  fi
done <<'ASSETS'
3d03b911727a502c5a6c1e9ea5c040ebe115cde0f6f99176d116fd6893080ba9 https://github.com/jdkato/voices/releases/download/v0.2.0/Voices.zip
a488ba5e4248c3f56ab9dd4fb58ddb0b22765782458d233f44aaf62c8627b409 https://github.com/vale-cli/Std/releases/download/v0.2.1/Std.zip
349c27e2e88402356eeaa2517c8b51a65ebd3c482a745f5618dbcb2d65e2879f https://github.com/vale-cli/write-good/releases/download/v0.5.1/write-good.zip
b0782139c8f3953794fbc51f6ef7d689d7a931aa7d648660bc8df8a4fbe7c039 https://github.com/vale-cli/vale/releases/download/v3.30.0/grammar-c.zip
6e06f0f6a654f8ed79c3e600ec092c8996cfa2050b5efdc63617a4a3363e0e0b https://github.com/vale-cli/vale/releases/download/v3.30.0/grammar-javascript.zip
3072319ae25f53eb08a987487696b34ac44ead40e7aa95bf1ed0c94d4f541ea2 https://github.com/vale-cli/vale/releases/download/v3.30.0/grammar-lua.zip
9249835371eea4bb3b7f341f1be699152ec649fbf728120139a87247dae503b5 https://github.com/vale-cli/vale/releases/download/v3.30.0/grammar-typescript.zip
36f24f42d4b28befef472b6ed8613c3d617fcf920fe39e3f3aca8425ab092044 https://github.com/vale-cli/vale/releases/download/v3.30.0/grammar-yaml.zip
2ac3df2baf7f61ea428f1dc97768451f57d0d7a819d0ad7759988978c472451f https://github.com/vale-cli/vale/releases/download/v3.30.0/grammar-toml.zip
ASSETS
cp .vale/views/SourceComments.yml "$scratch/styles/config/views/"
# Replace only the generated styles, not tracked files or the archive cache.
rm -rf "$cache/styles"
mv "$scratch/styles" "$cache/styles"

git ls-files --cached --others --exclude-standard -z -- '*.md' '*.ts' '*.js' '*.lua' '*.c' '*.yml' '*.yaml' '*.toml' ':!**/pnpm-lock.yaml' ':!.mise/locks/**' |
  while IFS= read -r -d '' file; do
    if [[ -f "$file" ]]; then printf '%s\0' "$file"; fi
  done | xargs -0 vale --no-global --output=line

# Check that the grammars and View see comments but not string values.
printf '%s\n' '// We utilize this.' 'const sample = "We utilize this.";' >"$scratch/comments.ts"
printf '%s\n' '# We utilize this.' 'sample: "We utilize this."' >"$scratch/comments.yaml"
for fixture in "$scratch/comments.ts" "$scratch/comments.yaml"; do
  if vale --no-global --output=JSON "$fixture" >"$scratch/findings.json"; then
    echo "Vale missed the test comment in $fixture" >&2
    exit 1
  fi
  jq -e '[.[][] | select(.Check == "write-good.TooWordy") | .Line] == [1]' "$scratch/findings.json" >/dev/null
done
echo 'Vale: no prose findings; comment extraction checks passed.'
