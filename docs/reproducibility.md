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

The Wolfi lock pins guest Podman and PyYAML. The build checks the SHA-256
of the `passt` archive from Debian Snapshot before it extracts pasta.
It also checks the Podman Compose and python-dotenv wheels before unpacking
them. It runs no install hooks.

`pnpm-workspace.yaml` applies to the root and all four image profiles. It disables
package lifecycle scripts, rejects exotic transitive sources and trust
downgrades, requires publication metadata and a seven-day release cooldown, and
verifies store integrity. Frozen installs still enforce these rules. Each profile has its own graph. A root install does not install the profiles.

## Image builds

Podman, Apple Container and Docker use the same Dockerfile.
On the host, apko builds one OS layer from the lock for that CPU.
CI uses a native runner for each CPU.

Each build gets a private folder for the OCI layout. Apko saves SPDX SBOMs
in `.artifacts/apko/sbom/`. The build script names the gzip archive after
the layer digest and publishes it with an atomic rename. A batch build
reuses that archive across profiles.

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

Run `mise run audit` to check the root and image pnpm graphs, pinned Mise
tools and Chrome advisories. The task uses pnpm audit, OSV and Trivy.
Trivy scans the repo and the host copies of gh and apko.

Build the images first, then run `mise run scan` to scan each profile
in the local image store. See the [image check commands](verification.md#image-checks).

A dependency issue rated Moderate or Medium or higher blocks the release,
even if there is no fix. Image scans also block High and Critical secret
findings. CI saves SBOMs and full reports, including suppressed and lower
severity findings. See [where to find them](verification.md#reports-and-scan-coverage).

The exception covers the OpenTelemetry 1.47.0 exporters in host `apko` 1.5.28.
It applies to CVE-2026-162186, CVE-2026-162188, and CVE-2026-162195.
The exception expires on January 6, 2027. Remove it when an apko release
includes OpenTelemetry 1.48.0 or later. [Upstream fix](https://github.com/chainguard-dev/apko/pull/2748)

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
