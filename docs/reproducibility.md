# Reproducible dependencies

Normal builds consume committed versions, hashes and dependency graphs. Refresh
them deliberately; launching a sandbox does not update them. See [lock inputs](#lock-inputs), [how to refresh](#refresh-the-locks), [scan rules](#vulnerability-checks) and [build limits](#limits).

## Lock inputs

| Input                                   | Lock source                                                         | Verification                                        |
| --------------------------------------- | ------------------------------------------------------------------- | --------------------------------------------------- |
| Wolfi packages and dependencies         | `packages/cli/image/apko.yaml`, `packages/cli/image/apko.lock.json` | Recipe agreement and exact packages for arm64/amd64 |
| Host tools, including apko and Trivy    | `mise.toml`, `mise.lock`, `.mise/locks/`                            | SHA-256 native artifacts and SHA-512 npm graphs     |
| Image mise binary                       | OCI digest in `mise.toml`                                           | Specified image content                             |
| pnpm and hc archives                    | `packages/cli/image/artifacts.json`                                 | SHA-256 before extraction                           |
| pasta, Podman Compose and python-dotenv | `packages/cli/image/artifacts.json`                                 | SHA-256 before extraction                           |
| Agent CLIs and agent-browser            | `packages/cli/image/tools/PROFILE/{package.json,pnpm-lock.yaml}`    | Frozen pnpm install with lifecycle scripts disabled |
| Chrome                                  | Version and both architecture hashes in `mise.toml`                 | Archive SHA-256                                     |
| Repository Node dependencies            | Root `pnpm-lock.yaml`                                               | Frozen install                                      |

`mise run lock:check` checks tool versions, platform locks, archive data and frozen graphs. Apko rejects a recipe that does not match its lock. The native lock lists exact versions, platforms, URLs and hashes. Apko uses the lock and checks its package repo.

Check the archive hash before running any host native tool. Never pipe a mutable remote installer into a shell. Mise uses Aube to install npm tools with frozen graphs and hash checks. CI checks the Mise binary's SHA-256 before it runs. It installs tools in a fresh folder with no cache.

Guest Podman comes from the Wolfi lock. The build checks the SHA-256 of the
`passt` archive from Debian Snapshot and extracts the pasta executable.
The build checks the wheels for Podman Compose and python-dotenv, then unpacks
them. It runs no install hooks. PyYAML comes from the Wolfi lock.

`pnpm-workspace.yaml` applies to the root and all four image profiles. It disables
package lifecycle scripts, rejects exotic transitive sources and trust
downgrades, requires publication metadata and a seven-day release cooldown, and
verifies store integrity. Frozen installs still enforce these rules. Each profile has its own graph. A root install does not install the profiles.

## Image builds

The same Dockerfile works with Podman, Apple Container and Docker. Apko
runs on the host. It builds one locked OS layer for the host CPU. CI uses
a native runner for each CPU.

Apko writes an OCI layout in a private temp folder and keeps SPDX SBOMs under `.artifacts/apko/sbom/`. The build script writes the one OS layer to a gzip archive named by its digest. It publishes the file with an atomic rename. Builds use their own work folders. A batch build reuses the archive for each profile.

The Dockerfile starts from `scratch`, adds that archive, copies the mise binary
from its pinned OCI image, then installs pnpm, Chrome and the selected agent.
Apple builds need no Docker daemon or intermediate image registry. Docker builds
use the builder's bundled frontend.

Only generated OS archives and declared image inputs enter the build context.
See [how we check images](verification.md#images-and-reproducibility).

## Refresh the locks

Refresh locks only to change dependencies. For normal setup, use `mise install` and the frozen setup task.

### Host tools

After changing a host pin in `mise.toml`, refresh that tool's platform locks.
These commands refresh the apko pin and verify the new lock.

```sh
mise lock --platform linux-x64,linux-arm64,macos-arm64 apko
mise install
mise run fmt
mise run image:versions:bump
mise run lock:check
```

Host Mise 2026.11.12 or later applies `[tool_config] locked = true` to the tools
declared in this project. Global tools follow their own lock policy.

### OS packages

Edit `packages/cli/image/apko.yaml`, keeping Node and gh versions consistent with `mise.toml`:

```sh
mise run fmt
mise run lock:update
mise run image:versions:bump
mise run lock:check
```

`lock:update` runs native `apko lock` for both architectures. It does not start a
guest or parse APK terminal output. Ordinary builds reassemble from the recipe
and committed lock without resolving new versions.

### Image tools and Chrome

Use this sequence after changing pnpm, hc or the Node-based agent tools.

```sh
mise run lock:tools
mise run image:versions:bump
mise run lock:check
```

`lock:tools` refreshes the Linux pnpm and hc archive pins and four pnpm graphs.
It verifies pnpm against GitHub release checksums and hc against its vendor manifest.

- For Antigravity, check both Linux archives against Google's SHA-512 manifest.
  Record their URLs and SHA-256 hashes in `packages/cli/image/artifacts.json`.
  Update `IMAGE_AGY_VERSION` in `mise.toml`.
- For pasta and Compose, update their pins in `packages/cli/image/artifacts.json`.
- For Chrome, update the version and both architecture hashes in `mise.toml`.
  Run `mise run audit:browser` and the image browser checks. A newer release
  alone does not require a pin update.

Check the hash before you unpack or run an archive.

After any refresh, review the changed pins and run the applicable
[image version bump](#image-versions) and
[source, audit, image and launcher checks](verification.md#checks). Commit all related manifests, locks and sidecars together. Lock checks alone do not cover the pre-push checks.

## Image versions

Each profile has its own SemVer and input fingerprint in `packages/cli/image/versions.json`. If you change build inputs or locked tools, run:

```sh
mise run image:versions:bump
mise run image:versions:check
```

The bump task increments the patch version of affected profiles only. Changes
to shared base inputs affect all profiles. CLI-only changes do not need an image
version bump. The launcher rejects stale fingerprints. The check also compares
versions against the Git baseline (PR base or prior push in CI). If the matching
image is absent, the next launch builds it. Existing sandboxes keep their images.

## Vulnerability checks

`mise run audit` checks the root and image pnpm graphs with pnpm audit.
It checks pinned Mise tools against OSV, scans the repository with Trivy and
checks Chrome advisories.
`mise run scan` scans all built profiles with your host's local runtime.
Build first. See the [image check commands](verification.md#image-checks).

Findings at Moderate or Medium and above fail, even without a fix. Image scans also block High and Critical secret findings. The table shows the approved Trivy exception in `.trivyignore.yaml`.

| Field    | Scope                                                               |
| -------- | ------------------------------------------------------------------- |
| Advisory | [CVE-2026-112366](https://nvd.nist.gov/vuln/detail/cve-2026-112366) |
| Package  | `picomatch@4.0.7`, bundled in the image's pnpm 12.25.1              |
| Path     | `opt/pnpm/dist/node_modules/picomatch/package.json`                 |
| Expiry   | 2026-12-18                                                          |

Keep the exception scoped to this bundled package and path. Remove it when a
fixed pnpm distribution is available; do not silently extend it or ignore
all unfixed findings. Complete reports keep suppressed and lower-severity
findings. CI keeps reports and SBOMs. See [where to find them](verification.md#reports-and-scan-coverage).

### Known dependency issues

- The pnpm `12.29.0` Linux x86_64 archive also bundles `picomatch@4.0.7`.
  The image exception for CVE-2026-112366 expires on December 18, 2026.
- Host gh 2.107.0 and apko 1.5.15 link `golang.org/x/net` v0.63.0.
  Version v0.64.0 fixes [hostname processing](https://pkg.go.dev/vuln/GO-2026-7051)
  and [HTTP/2 trailer handling](https://pkg.go.dev/vuln/GO-2026-7052).
  The release script uses gh with GitHub. Local and CI image builds use apko
  with the locked Wolfi repository. Both act as clients. Keep the recipe and
  lock under review because a malicious hostname can consume CPU.
  The Wolfi guest packages for gh and Git LFS include the fixes.
  Mise audits tool versions. Check the Go modules in the host binaries
  with Trivy via `mise run audit:host-tools`.
- The host tool audit reports the macOS FFmpeg pin as unchecked because OSV
  lacks coverage for its Conda package.

Hashes show that files match their pins. They do not prove that files lack flaws. Trivy does not cover every native download or Chrome fix. The Chrome audit reads Google's Linux desktop stable release notes. It fails on newer fixes at Medium or higher. It cannot match fixes with no public severity rating.

## Limits

- Exact package locks do not guarantee byte-identical final OCI images. Later
  installation metadata and timestamps can vary.
- Locks do not keep withdrawn packages. Missing pinned artifacts make builds
  fail rather than silently upgrade. Long-term rebuilds need retained images,
  caches, mirrors or snapshot repositories. See
  [Chainguard's package retention policy](https://www.chainguard.dev/docs/chainguard/containers/building-and-modifying/packages/package-model).
- Reproducible image inputs do not constrain tools installed later by a guest
  repository or make every native binary visible to vulnerability scanners.

See apko's [recipe format](https://github.com/chainguard-dev/apko/blob/main/docs/apko_file.md)
and [native lock schema](https://github.com/chainguard-dev/apko/blob/main/pkg/lock/lock.go).
