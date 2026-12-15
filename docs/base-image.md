# Base image

All five profiles use Wolfi Linux. In the guest, use Mise for language
tools and APK for system libraries, compilers and headers.
See how we [pin dependencies](reproducibility.md) and [test images](verification.md).

## Why Wolfi

Wolfi uses glibc for the Linux CLIs and browser. Apko builds the image. Each platform has pins in `packages/cli/image/apko.lock.json`. Tests check the package list, tool versions and the lowest allowed OpenSSH version.

Glibc helps run prebuilt Linux tools. It cannot make every binary or library work. Read [how glibc and musl differ](https://www.chainguard.dev/docs/chainguard/containers/concepts/glibc-vs-musl).

Wolfi is the only supported base. [Mount options](sharing.md#available-mounts)
determine guest access to host files.

## Add repository dependencies

The shared images omit npm, npx, compilers, make and development headers.
Install the tools your repo needs inside the guest. For a Python and Go repo, use a config like this:

```toml
[tools]
python = "3.13"
go = "1"

[bootstrap.packages]
"apk:build-base" = "latest"
"apk:openssl-dev" = "latest"

[tasks.versions]
run = ["python --version", "go version"]
```

Read the repo's Mise config before you trust it. The image does not trust configs or run their hooks on its own. Run these in the guest:

```sh
mise trust
mise install
mise run versions
```

By default, guest processes run as UID 1000. To install system packages,
run the command for your host from the account that owns the sandbox.
Replace `feature` with your sandbox name. The command runs APK as root
inside the guest.

```sh
# Linux
podman --remote=false exec --user 0 feature apk add build-base openssl-dev

# macOS
container exec --user 0 feature apk add build-base openssl-dev
```

On macOS, a root sandbox created with `--no-nested-containers` can apply
`[bootstrap.packages]` from a trusted repo. In that repo, run
`mise bootstrap packages apply --manager apk`. Use package names from the
guest’s Wolfi repositories.

Installed packages survive a restart. Deleting the guest removes those
packages and leaves shared host files in place.

Mise uses its own [tool backends](https://mise.jdx.dev/dev-tools/backends/).
Prebuilt tools often need no compiler. Source builds and native extensions need the right headers and libraries. See how Mise [uses APK](https://mise.jdx.dev/bootstrap/packages/apk.html) and [installs Python](https://mise.jdx.dev/lang/python.html#how-mise-installs-python).

## Find packages

To refresh the package list, replace `apk add build-base openssl-dev` with
`apk update` in the host command above. Search for packages in the guest
before you install them.

```sh
apk search 'go-*'
apk search ninja
apk policy openssl-dev
```

Names can differ from other distributions: Ninja is `ninja-build`, and Chrome
uses `libnss` rather than the metadata-only `nss` package. Common build packages
include `build-base`, `cmake`, `pkgconf`, `openssl-dev` and `zlib-dev`. Check their
available versions and dependencies rather than relying on catalogue counts.
Read the [Wolfi guide](https://www.chainguard.dev/docs/open-source/wolfi#find-wolfi-packages). It shows how to find packages.

## Compatibility limits

- Adapt repositories that assume `apt`, Debian package names or `.deb` files.
  Mise does not translate these commands.
- Some utilities use BusyBox. Install `coreutils` or `findutils` when scripts
  require GNU-specific behavior.
- Check required package names, library layouts and source-build dependencies
  for each repository. Glibc and a large catalogue do not prove compatibility.
- Do not mix Alpine and Wolfi packages, even though both use APK.
- Packages installed by a guest repository are outside the image's exact
  inventory guarantee. Image rebuilds also depend on pinned artifacts remaining
  available; see [rebuild limits](reproducibility.md#limits).

A clean scan covers the known package list and advisory feeds. It cannot certify every binary or prove one Linux base safer than another.
