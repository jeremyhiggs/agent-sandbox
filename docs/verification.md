# Verification

Use this runbook to select checks and understand their scope. The commands
describe current test coverage, not a record of a fresh passing run. Follow
[AGENTS.md](../AGENTS.md) for the required pre-commit and pre-push checks.

- [Source checks](#checks)
- [Image checks](#image-checks)
- [Launcher checks](#lifecycle-mounts-and-terminals)
- [Local integration smoke tests](#local-integration-smoke-tests)
- [Palette screenshots](#palette-screenshots)
- [Codex lifecycle](#codex-lifecycle)
- [Development cleanup](#development-cleanup)
- [Reports and limits](#reports-and-scan-coverage)
- [CI coverage](#ci-coverage)
- [Releases](#releases)

## Checks

Use the pinned tools and frozen dependencies. If installation is missing or
dependencies changed, run `mise install` and `mise run setup` first.
Normal verification must not refresh locks.

```sh
mise run check ::: audit
```

`check` covers formatting, lint, type checks, unit tests, lock consistency and
the live Chrome advisory audit. Chrome fails on published Medium or higher fixes
in a newer Linux stable release. The audit requires network access. `audit`
checks root and profile pnpm graphs, mise tools against OSV, repository Trivy
findings and Chrome advisories. Running both tasks together runs the shared
Chrome advisory check once. A newer version alone does not require an update.
If the feed returns HTTP 429, the audit retries twice. It waits 5 then 15 seconds
unless the server specifies a delay. A delay over 60 seconds or a third 429
fails the audit.

The lock check also checks each image SemVer and fingerprint against the source. If you change a build input, run `mise run image:versions:bump`. CI rejects changed inputs without a version bump.

Use `mise run fmt` to format files and `mise run lint` to check them.
`mise run typecheck` checks TypeScript and the Swift screenshot helper on macOS.
The full `check` task includes lint and type checks. Vale checks docs and comments; fix every warning and error. It uses pinned, hash-checked Voices, Direct and write-good rules and grammars. `mise run lint:smells` reports code complexity and duplication without a pass threshold. CI run steps may have at most five nonblank lines.

| Files                                            | Formatter    | Linter                    |
| ------------------------------------------------ | ------------ | ------------------------- |
| JavaScript, TypeScript, Markdown, JSON, and YAML | Biome        | Biome                     |
| GitHub Actions workflows                         | Biome        | Biome, actionlint, zizmor |
| TOML                                             | Taplo        | Taplo                     |
| Shell scripts                                    | shfmt        | ShellCheck                |
| Lua scripts (Rex)                                | StyLua       | Lua Language Server       |
| Swift helper (Mac)                               | swift-format | swift-format and swiftc   |

Run `mise run test:lua` for the Rex unit tests. The standard `mise run test`
task and CI run each `packages/rex/tests/*.test.lua` suite in a fresh Lua 5.1
process. These tests use fixtures and need no Rex server.

Use `mise run fmt:lua` to format Lua files. Run `mise run lint:lua` to check
them. The lint rules allow the `rex` global that the host sets.

pnpm owns the formatting of its generated YAML lockfiles. `lock:check` validates
the root and all four image profile locks with frozen pnpm installs. Biome lints
the Aube YAML lock, and `lock:check` verifies its pinned content hash.

For docs-only changes, run source checks and the privacy review. Skip image checks only if runtime, builds, config and tools stay the same. Follow [AGENTS.md](../AGENTS.md) for the other checks.

For changes to the CI bootstrap or host tool locks, run `mise run check:bootstrap`.
It runs `scripts/ci-setup.sh` in a fresh Linux guest on the host architecture.
Only the bootstrap script, Mise config, lock and npm sidecars enter the
read-only mount. The task uses the same local runtime as the image checks.
Pass `docker` to use Docker.

## Image checks

Each runtime has its own image store. Use the same runtime to build,
test and scan all five profiles. Report the architecture you tested.

- **Linux x86_64 with rootless Podman.** Run `mise run check:image` or use the
  [isolated Podman script](#isolated-podman-checks).
- **Apple silicon with Apple Container.** Run `mise run check:image`.
- **Docker.** Run `mise run check:image docker` to match CI.
  Use `mise run check:image:runtime:ci` to check existing Docker images.

The `check:image` task checks the build context and builds `base`, `codex`,
`opencode`, `claude` and `agy`. It scans the images even if a runtime check fails.

To check the JSON output for the local base image, run `mise run scan:json`.
It applies the same policy, saves native reports and sends diagnostics to
stderr. Run the full scan to cover the other profiles.

On Linux x86_64 and Apple silicon, `mise run test:package` builds the native
archive and checks its files and SHA-256 hash. It runs the Node SEA outside
the repo with no Node on `PATH`. On macOS it also checks the ad hoc signature.
Run `mise run test:package:live` to build the image and test the packaged CLI
with the local engine.

### Isolated Podman checks

On Linux, run `scripts/podman-security.sh check` to check the context, build, test and scan
all five profiles with rootless Podman. It scans the images even if a
runtime check fails. Use `build`, `runtime` or `scan` to run one stage.
Use `audit` for the dependency, host tool, repository and Chrome audits.

If your shell runner asks for approval, scope it to the absolute path of
`scripts/podman-security.sh` in this worktree. The script accepts only
these commands. It reuses its local image store and scan cache under
`.artifacts/podman-security/`. Find the reports under `.artifacts/`.

After building the base image, run `scripts/podman-security.sh rex` to
verify block launch, inspection, stop confirmation, restart and focus.
Both the smoke test and capture use the same approval path.

### Capture the Rex block

On Linux use the base image in the private Podman store. On Apple silicon
Macs use the base image in Apple Container. Use Rex Server 1.1 (preview 4 or
later). Run `mise install` for Node.js, FFmpeg with libx264 and ffprobe.

Put Chromium or Chrome on PATH. The recorder tries `chromium` and
`chromium-browser` before `google-chrome`, `google-chrome-stable` and `chrome`.
Set `REX_CAPTURE_CHROMIUM` to a command or path to override the search.
It takes precedence over `REX_CAPTURE_CHROME`. A missing browser or invalid
override stops capture before Rex starts. On macOS the recorder follows
symlinks into the app bundle. For Chrome outside PATH, run
`export REX_CAPTURE_CHROMIUM="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"`.
Use `REX_CAPTURE_FFMPEG` to select another FFmpeg executable.
See the [Rex capture skill](../skills/rex-block-capture/SKILL.md) for the recorder API.

```sh
# Linux
scripts/podman-security.sh rex-capture

# Apple silicon Mac
mise run capture:rex
```

Each command starts a private Rex server. The browser measures a 1280 × 800 desktop
viewport and a 430 × 932 mobile viewport. The task resizes the terminal and
block to fit each grid, sends keys to Rex and renders its HTML in the browser.
This needs no screen recording permission.

Find the PNGs and silent MP4s under `.artifacts/rex-control-capture-*/`.
The task checks the dimensions, decodes each video and verifies that the
terminal accepts input after the block closes. Both layouts cover Shell
launch, stop confirmation and restart. Linux also covers mount inspection.

For a native Mac recording, use an unlocked Apple silicon Mac with Rex.app
in `/Applications`. You need the current base image in Apple Container,
FFmpeg with libx264, and the Peekaboo CLI. Open the signed Peekaboo.app
with Screen Recording and Accessibility access. Run one capture at a time.

```sh
mise run capture:rex:native
```

The task copies Rex.app into a temporary profile and checks its connection
to a private Unix socket. Leave the demo window open while Peekaboo records
it. The task checks the Shell guest settings, stop, restart and terminal
focus. It saves five PNGs and an MP4 under `.artifacts/rex-native-*/`.
Review the window contents before sharing.

Run `mise run test:register:rex` with Rex Server 1.1 (preview 4 or later) to
check real registration and reload on a disposable server. It checks the
action and block plugin and confirms that a session survives reload.
Run `mise run test:package` to check that the native archive can install the
Lua modules from its executable.

### Images and reproducibility

Context checks allow declared inputs and exclude private files, worker reports and installed tools. Package checks compare the APK list with the lock for that platform.

Runtime checks verify tool versions, agent separation and launch flags. They check for OpenSSH 10.4 or newer. They also check that the image lacks npm, npx, compilers, make and pkg-config. They open a Chrome page through agent-browser, check its title and close Chrome. See [locks and hashes](reproducibility.md).

## Lifecycle, mounts, and terminals

On Linux, `mise run test:smoke:cli` writes to a linked Git worktree and
checks who owns the new files. It tests read-only logins, guest hc input
and loopback TCP. It checks that the CLI leaves unmanaged containers alone.
It also installs tools with guest Mise and runs them again after a restart.
The test removes its own fixtures and containers.

After building the base image, `mise run test:nested` verifies a rootless
Podman build, a standalone container and a two-service Compose stack in a
disposable sandbox. It builds from a shared linked worktree and tests inner
read/write and read-only bind mounts alongside synthetic Codex auth and skills
mounts. It also tests HTTP from the guest and host loopback, DNS between Compose
services, and that an image can run again after a guest restart.

On macOS, the launcher checks use images from the Apple Container store.
Run `mise run build` there to prepare the images. On Linux, the launcher
smoke uses the rootless Podman store and builds the base profile if needed.

When you change the launcher, mounts, file state, terminals or hc links, run:

```sh
mise run test:smoke:cli
```

For changes to release packaging or its launcher, run `mise run test:package`
and `mise run test:package:live`. The latter runs the CLI lifecycle against the
extracted archive.

The test uses a throwaway linked worktree, fake logins and scratch hc config in its own session. It leaves the normal host core and other containers alone. Tests cover:

- Lifecycle, independent terminals, foreground attach/detach, restart, deletion
  and automatic removal on stop for `--rm` guests.
- Literal arguments, executable paths containing spaces, piped stdin and
  workload exit codes, including nonzero exits.
- Checkout/worktree metadata, starting directories, independent directory mounts,
  read/write modes and mappings retained across stop/start.
- Host-state exclusion by default, read-only skills, auth-file isolation,
  blocked writes/atomic replacement and remounting a host-replaced auth file.
- JSON launch/discovery/restart/deletion and direct exec with output on stderr
  and a preserved exit code.
- hc registration, selected core sessions and cleanup after restart or session
  changes.

Unit tests check mount aliases and symlinks, bad Git metadata, JSON parse errors and literal `--json` arguments. Bad interactive JSON requests must fail before they reach the runtime. JSON scan failures keep the report path.

Package tests run the launcher outside the repo. They check caller CWD, version switching and the built-in skill. They check that registration leaves other config alone.

These tests make no model requests. Fake auth and CLI versions do not establish
working provider login, subscription access or token refresh. Apple's VM still sees the auth file's parent folder. The same login refresh limits apply. See [login limits and recovery](sharing.md#codex-read-only-authentication).

## Local integration smoke tests

Run `mise run test:smoke` to test the CLI with the local engine. Both platforms run the CLI, Herdr and Rex tests in order. On Linux, put `hc` and `rex` on `PATH`. The Herdr test checks Core registration, terminal launch, stop, restart and removal without a desktop app. The Mac suite needs Git, Apple Container and local images. Build them from the revision you are testing with `mise run build`.
The focused Herdr and Rex checks need only the matching `base` image. On macOS, they start Apple Container if needed.

### Herdr app

Install `Herdr.app` in `/Applications` and put `hc` on `PATH`. From a logged-in
macOS desktop session, run `mise run test:smoke:herdr`. It starts a hidden Herdr
instance with its own app profile and Core socket. It checks that two sandbox
terminals join the same space and tab while a fixture tab stays selected. It then
cleans up the sandbox and test instance. It uses no agent login.

### Rex

With Rex or Rex Beta installed, or `rex` on `PATH`, run `mise run test:smoke:rex`. It
starts its own Rex server on a temporary Unix socket and can run without the
Rex app open. The test mounts a fixture checkout, sends
input to a real sandbox through Rex and checks the reply. It verifies that a
second pane and a restart reuse the session, then checks that deleting the
sandbox closes the session. It uses no agent login.

#### Amber

Set `AMBER_LUA` and `AMBER_BIN` to the absolute paths of Amber 0.2.5's
`amber.lua` and executable. Build the base image, then run
`mise run test:smoke:amber`. The test builds a release package and runs Amber
against a pinned local Git fixture in a disposable Rex profile. It checks
launcher errors, migration from standalone registration, and Lua reload
after a pin change. It also checks block actions and the sandbox lifecycle.
It uses no model login.

Run `mise run test:smoke:amber -- --config-only` to check install, reload and
block opening without a container runtime.
On Linux, `scripts/podman-security.sh rex-amber` uses the worktree's
verification store if you built the base image there.

## Palette screenshots

Run these on an Apple silicon Mac after you build the base image. They capture checkout choices and the create, stop and restart prompts. Each run uses a temp Git checkout. It checks the container state before each shot. The commands never need a model login.

For Herdr, run `mise run screenshots:herdr`. It launches an isolated app and
core, drives the palette views through fixture commands, and uses Herdr's
built-in window capture. It saves the PNGs under
`.artifacts/screenshots/herdr/`.
Use `mise run screenshots:herdr -- --auth-only` to capture the Antigravity
login option and the Claude Code login-file input without creating a sandbox
or building the base image.

## Codex lifecycle

`mise run test:codex:live` uses real subscription requests and is opt-in, outside
routine pre-push checks and CI. It requires:

- An existing file-backed host ChatGPT login and installed shared agent skills.
- Open Herdr, host Git and hc, and the host `privacy-gate` command.
- Working Apple Container images and enough resources for the assigned task.

The test mounts the normal `auth.json` read-only and shares skills. It checks login and state boundaries. It gives the agent a task in a throwaway worktree, checks the tests and commit, and tests shell/exec, stop/start and hc parent reporting. It uses the default host core. It cleans up only its machine and host terminal. Read-only auth can fail when the login needs a refresh. See [how to recover](sharing.md#codex-read-only-authentication).

Before teardown it verifies the worker's structured report and saves
`handoff.json` outside the guest. The fixture, commit and `report.json` remain in
`.artifacts/codex-lifecycle-*`. If it fails before saving a verified handoff, it
stops and retains the sandbox. Inspect both before manual deletion.
See [worker handoff](herdr.md#worker-handoff) for the durable reporting pattern.

We have not tested Claude Code or OpenCode with real model requests or login refresh. Offline checks use the pinned CLIs. They show that Claude Code reads a fake token and OpenCode imports fake credentials. They test guest state but do not prove real access or renewal.

## Development cleanup

Run cleanup after the last development check:

```sh
mise run cleanup -- --dry-run
mise run cleanup
```

The task removes test sandboxes that declare this checkout's label and build files,
including release archives. Run it only after all tests and release checks end.

It clears unused, unshared Agent Sandbox build cache entries on the local
builders, including entries from other checkouts of this repo. It keeps OS
archives if a builder check fails, so the next run can find their cache entries.
It keeps user sandboxes, audit reports, saved Codex handoffs and other cache
entries. It does not stop the shared builders.

Add `--image TAG` for each unused versioned image tag you created. The task
keeps images that other containers use. Delete personal sandboxes with the
normal `agent-sandbox delete` command.

## Reports and scan coverage

Keep reports under ignored `.artifacts/`:

- `vulnerabilities-{container,docker,podman}-agent-sandbox-*.json` for image scan reports.
- `vulnerabilities-repo-UUID.json`
- `vulnerabilities-*.trivy.json` for the scanner version, effective cache and
  database metadata observed after each successful scan, including scans whose
  findings fail policy. This is a post-scan cache observation: another process
  can refresh the shared database between the scan and the metadata read.
- `browser-release.json` for the Chrome pin, the latest Linux stable release
  in the vendor feed, and published severity-rated fixes newer than the pin.
- `apko/sbom/` for native SPDX SBOMs.

See [which findings block a release](reproducibility.md#vulnerability-checks) and what the scans cover.

Trivy writes the complete JSON report, then `trivy convert` renders a native
table and enforces the severity thresholds using that same scan. Image scans include
vulnerabilities and secrets. Exit 42 means policy findings; execution errors keep
their exit status, including 126/127 for unavailable tools. An error, exclusion or
unrun check is not a clean scan. The CLI prints a `--json` result apart from the Trivy report. It sends scan output to stderr.

Docker scans inspect the chosen daemon. They report the real image ID and platform. They export that ID through Docker before scanning. This keeps the context's SSH or TLS transport and never falls back to a registry.

Podman scans inspect the local rootless store. They report the image ID and
platform, then export that ID to a Docker archive for Trivy.

Apple Container scans export the OCI layout because Trivy has no native Apple image source. Each scan has its own report and sidecar path, so scans cannot replace each other's inputs. Docker runtime fixtures use `--pull=never` and `--rm`. Cleanup removes their anonymous volumes too. Runtime checks run the real entry points. They do not scan for flaws.

Do not build the same local tags in more than one worktree at once. Check with other build and scan owners before you clean images or caches. Save their reports first. Check the exact tags on the active daemon before you decide an image is missing.
Do not use broad image or volume pruning as test teardown. Delete only owned
fixtures and volumes, preserving the original test failure if cleanup also fails.
Old reports and mock tests do not count as fresh scans. When you quote results, keep the scanner, database, platform and image ID.

`mise run audit:host-tools` checks the repository's Mise pins and the running
Mise version against OSV. Use Mise 2026.11.12 or later. The report in
`.artifacts/mise-audit.json` includes lower and unrated findings and tools
Mise could not look up. Trivy also scans the installed gh and apko binaries
for Go dependencies on the current host. It records all severities in
`.artifacts/vulnerabilities-host-*.json`.
Use an isolated Trivy cache if another scan holds its lock; do not disable scans.

## CI coverage

Source and lock checks, release planning, and the dependency, tool and Chrome
audits run automatically on pull requests. Linux x86_64 and Linux arm64 both
check the Docker build context and build, run and scan every image profile.
CI uploads vulnerability reports and OS SBOMs. If a runtime check fails, CI
still scans the image and marks the job as failed.

### Pre-merge verification

1. After automatic checks pass, open the latest **CI** run for the PR. The
   run needs one environment approval even if the version stays the same.
2. Review the commit and any workflow changes. Select **Review deployments**,
   select **pre-merge-verification**, then choose **Approve and deploy**.
   GitHub records the approval for this run.
3. Fresh runners build and check both native CLI archives with
   `mise run test:package`. A separate runner on each platform downloads its
   archive and manifest by artifact ID and runs `mise run test:release-binary`
   without a rebuild.
4. Wait for `merge-readiness` to pass. It requires successful source and
   release checks, audits, both image checks, approval, packaging, and
   native verification. A new push cancels the previous PR run and needs
   a fresh approval. Update the branch when `main` advances.

| Coverage            | Linux x86_64   | Linux arm64        | macOS arm64 |
| ------------------- | -------------- | ------------------ | ----------- |
| Docker image checks | `ubuntu-24.04` | `ubuntu-24.04-arm` |             |
| Native CLI package  | `ubuntu-24.04` |                    | `macos-15`  |

Linux tests the packaged CLI with rootless Podman.
[GitHub-hosted Macs](https://docs.github.com/en/actions/reference/runners/github-hosted-runners)
verify the signature and run the native CLI. They cannot run nested VMs,
so test Apple Container on a local Mac before publication.

If a native runner never starts, check the job annotations and
retry the failed job on the latest PR run.
Use **Run workflow** to test packages before opening a PR. Only a PR run
reports the `merge-readiness` check used for merging.

At **00:00 UTC** each day, CI audits tools and scans all images. Turn on Dependabot alerts, not update PRs.

#### Repository settings

Ask the maintainer before setting up `pre-merge-verification` in
**Settings → Environments**. Add the maintainer as a required reviewer and allow
self-review. Turn off admin bypass and leave secrets out of this environment.
If you set branch rules, allow PR merge refs.

The approval job checks the review log for this run. If the log has no
approval for this environment, the job fails.

Once the workflow is on `main`, verify that the latest run of every open PR
targeting `main` reports `merge-readiness`. Then, with maintainer approval,
require that check from GitHub Actions in an active ruleset for `main`. Require
branches to be up to date and leave the bypass list empty. Keep any existing
PR rules. Wait to enable the rule if an open PR lacks the check.

## Releases

Before you merge a version bump to `main`, run both checks on an Apple silicon Mac and a Linux x86_64 host.

```sh
mise run test:package:live
mise run test:smoke
```

To cut a release, bump the stable version in `package.json` by hand.
Add notes under `## [X.Y.Z] - YYYY-MM-DD` in `CHANGELOG.md`.
Use the standard change categories. PRs that leave the version alone
need no release notes.

CI uses Git and version sort to compare the version with the event’s base SHA.
Only a push to `main` with a higher version can trigger a release.
Changelog Reader checks the notes.

An unchanged version on `main` skips package builds and publication. A version
bump builds and verifies both archives on fresh runners from the merged commit.
The release job uses only the archive artifacts from that run.

Once source checks, audits, image checks and both native test suites pass,
CI downloads the tested artifacts by ID. It checks each archive and combines
the manifests into one `SHA256SUMS`. Git pushes `vX.Y.Z` without force.
A conflicting tag stops the release. GH Release publishes both archives
and the manifest from a draft.

Turn on immutable releases under **Settings → General → Releases**. CI checks the exact tag and the published hashes. `gh release verify` checks the signed release proof. Run `mise run test:release` to test these rules without a real release.

If the release fails, rerun the same version-bump workflow. If you merge new code, bump the version again and add new notes.
