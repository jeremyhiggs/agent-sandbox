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
Chrome advisory check once.

The lock check also validates the independent image semantic versions and input
fingerprints against the source. Use `mise run image:versions:bump` after a real
image-input change; CI rejects a changed fingerprint without a version increase.

Use `mise run fmt` to format files and `mise run lint` to check them.
`mise run typecheck` checks TypeScript and the Swift screenshot helper on macOS.
The full `check` task includes lint and type checks.

| Files                                            | Formatter | Linter               |
| ------------------------------------------------ | --------- | -------------------- |
| JavaScript, TypeScript, Markdown, JSON, and YAML | Biome     | Biome                |
| GitHub Actions workflows                         | Biome     | Biome and actionlint |
| TOML                                             | Taplo     | Taplo                |
| Shell scripts                                    | shfmt     | ShellCheck           |
| Lua scripts (Rex)                                | StyLua    | Lua Language Server  |

Use `mise run fmt:lua` or `mise run lint:lua` to run just the Rex Lua checks.
The lint configuration recognizes the `rex` global provided by the host.

pnpm owns the formatting of its generated YAML lockfiles. `lock:check` validates
the root and all four image profile locks with frozen pnpm installs. Biome lints
the Aube YAML lock, and `lock:check` verifies its pinned content hash.

Documentation-only changes need source checks and privacy review when they do
not affect runtime behavior, build inputs, configuration or dependencies.
Other publication checks remain defined in [AGENTS.md](../AGENTS.md).

## Image checks

Run `mise run check:image` to verify images with Apple Container, the runtime
used by the launcher and its smoke tests. Linux CI uses Docker. Run
`mise run check:image docker` to reproduce the CI image checks locally.

The task checks the build context, builds `base`, `codex`, `opencode`, `claude`,
and `agy`, then runs the runtime checks and scans. It still scans if a runtime
check fails. Report the architecture you tested. The two runtimes have separate
image stores.

On Apple silicon, `mise run test:package` builds the release archive, verifies
its SHA-256 checksum and packaged inputs, and executes the native launcher outside
the source checkout. PR CI runs this check and retains the archive that the release
job publishes. It does not by itself prove installation from a published GitHub
release or actual Apple Container execution. Run `mise run test:package:live` on
Apple silicon to build the packaged base image and run the CLI lifecycle smoke
test with the exact extracted launcher.

Use `mise run check:image:runtime` for runtime checks against existing Apple
Container images. Use `mise run check:image:runtime:ci` for Docker images.

Use `mise run scan:json` for the focused Apple base-image scan through the JSON
CLI path. It runs the same policy gate, keeps native reports, and sends scanner
diagnostics to stderr. It does not replace the scan of every profile above.

### Images and reproducibility

Context checks include declared inputs and exclude private files, retained worker
reports and installed dependencies. Package checks compare the installed APK
inventory with the architecture lock.

Runtime checks cover bundled tool versions, agent separation, supported launch
flags, OpenSSH 10.4 or newer, and absence of npm, npx, compilers, make and
pkg-config. They open a Chrome page through agent-browser, verify its title and
close the browser. See [reproducibility](reproducibility.md) for locks and hashes.

## Lifecycle, mounts, and terminals

After building the base image, `mise run test:nested` verifies a rootless
Podman build, a standalone container and a two-service Compose stack in a
disposable Apple guest. It builds from a shared linked worktree and tests inner
read/write and read-only bind mounts alongside synthetic Codex auth and skills
mounts. It also tests HTTP from the guest and macOS loopback, DNS between Compose
services, and that an image can run again after a guest restart.

Launcher checks need Apple Container running and the images in its image store.
Run `mise run build` if they are missing. Docker image checks use a separate
image store and do not prepare these launcher tests.

For launcher, mounts, persistence, terminal or hc integration changes:

```sh
mise run test:smoke:cli
```

For changes to release packaging or its launcher, run `mise run test:package`
and `mise run test:package:live`. The latter runs the CLI lifecycle against the
extracted archive.

The harness uses a disposable linked worktree, fake credentials and scratch hc
configuration in a separate session. It preserves the normal host core and
unrelated containers. Coverage includes:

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

Unit tests also check mount aliases and symlinks, invalid Git metadata, JSON
parsing errors and literal `--json` arguments. Invalid interactive JSON requests
must fail before runtime access, and JSON scan failures retain their report path.
Installer tests cover copied-runtime independence, caller CWD, reinstalling,
bundled guidance and refusal to replace unrelated files.

These tests make no model requests. Fake auth and CLI versions do not establish
working provider login, subscription access or token refresh. Apple's internal
auth-parent export and refresh limits remain in effect; see
[authentication boundaries and recovery](sharing.md#codex-read-only-authentication).

## Local integration smoke tests

Run `mise run test:smoke` to run the CLI, Herdr, and Rex smoke tests in order.
The suite needs an Apple silicon Mac with Git, Apple Container, and locally built
images. Build them from the revision you are testing with `mise run build`.
The focused Herdr and Rex checks need only the matching `base` image. They start the
Apple Container service if needed and check prerequisites before creating a
sandbox.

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

## Palette screenshots

Run these on an Apple silicon Mac with the base image built. They capture the
checkout choices and the create, stop, and restart confirmations. Each run uses
a temporary Git checkout and verifies the container state before capturing
lifecycle confirmations. The commands never request a model login.

For Herdr, run `mise run screenshots:herdr`. It launches an isolated app and
core, drives the palette views through fixture commands, and uses Herdr's
built-in window capture. It saves the PNGs under
`.artifacts/screenshots/herdr/`.
Use `mise run screenshots:herdr -- --auth-only` to capture the Antigravity
login option and the Claude Code login-file input without creating a sandbox
or building the base image.

For Rex:

1. Use a clean macOS test login with one Rex window on a dedicated local server.
2. Install the [Agent Sandbox palette](usage.md#configure-rex) from the checkout under test. Enable Rex Remote Control.
3. Set `REX_SERVER` to the test server's Unix socket endpoint.
4. Grant Screen Recording and Accessibility to the test terminal.
5. Get the desktop client ID from `rex client ls`, then run:

```sh
mise run screenshots:rex -- --client CLIENT_ID
```

Bring the Rex test window to the front during Swift compilation and leave it
there. Hide the Rex sidebar so the fixture sandbox name appears only once in
the picker. If more than one Rex window is open, pass `--window WINDOW_ID`;
the command lists available IDs when it cannot select a unique window. It
captures the selected window and its popovers under
`.artifacts/screenshots/rex/`. Use English in both apps for the named UI
checkpoints.

## Codex lifecycle

`mise run test:codex:live` uses real subscription requests and is opt-in, outside
routine pre-push checks and CI. It requires:

- An existing file-backed host ChatGPT login and installed shared agent skills.
- Open Herdr, host Git and hc, and the host `privacy-gate` command.
- Working Apple Container images and enough resources for the assigned task.

The harness mounts the normal `auth.json` read-only and shares skills. It checks
login and state boundaries, assigns a task in a throwaway worktree, verifies its
tests and commit, exercises shell/exec and stop/start, and checks native hc parent
reporting. It uses the default host core and cleans up only its own machine and
orchestrator terminal. Read-only auth can fail when refresh is required; use the
[recovery procedure](sharing.md#codex-read-only-authentication).

Before teardown it verifies the worker's structured report and saves
`handoff.json` outside the guest. The fixture, commit and `report.json` remain in
`.artifacts/codex-lifecycle-*`. If it fails before saving a verified handoff, it
stops and retains the sandbox. Inspect both before manual deletion.
See [worker handoff](herdr.md#worker-handoff) for the durable reporting pattern.

Claude Code and OpenCode authenticated model tasks and refresh remain unverified.
Offline checks against the pinned agent CLIs have verified synthetic-token
recognition by Claude Code and credential import by OpenCode. These checks and
the guest-local state tests do not prove real-account access or renewal.

## Reports and scan coverage

Keep reports under ignored `.artifacts/`:

- `vulnerabilities-{container,docker}-agent-sandbox-*.json` for image scan reports.
- `vulnerabilities-repo-UUID.json`
- `vulnerabilities-*.trivy.json` for the scanner version, effective cache and
  database metadata observed after each successful scan, including scans whose
  findings fail policy. This is a post-scan cache observation: another process
  can refresh the shared database between the scan and the metadata read.
- `browser-release.json` for the Chrome pin, the latest Linux stable release
  in the vendor feed, and published severity-rated fixes newer than the pin.
- `apko/sbom/` for native SPDX SBOMs.

See [vulnerability policy and exceptions](reproducibility.md#vulnerability-checks)
for publication thresholds and coverage limits.

Trivy writes the complete JSON report, then `trivy convert` renders a native
table and enforces the severity thresholds using that same scan. Image scans include
vulnerabilities and secrets. Exit 42 means policy findings; execution errors keep
their exit status, including 126/127 for unavailable tools. An error, exclusion or
unrun check is not a clean scan. The CLI's `--json` envelope remains separate from
Trivy's report; scanner output goes to stderr in this mode.

Docker scans inspect the selected daemon, report the actual image ID/platform,
and export that ID through the Docker CLI before scanning the archive. This
preserves the selected context's SSH or TLS transport without registry fallback.
Apple Container scans export its OCI layout because Trivy has no native Apple
image source. Each invocation owns a unique report and sidecar path, so concurrent
scans cannot replace each other's policy input. Docker runtime fixtures use `--pull=never` and `--rm`; automatic
removal includes their anonymous volumes. These runtime checks exercise actual
entry points separately from vulnerability scanning.

Avoid concurrent worktrees building the same local tags. Coordinate image or
cache cleanup with all active build/scan owners, save their reports first, and
inspect exact references on the selected daemon before diagnosing missing images.
Do not use broad image or volume pruning as test teardown. Delete only owned
fixtures and volumes, preserving the original test failure if cleanup also fails.
Historical reports and mocked orchestration tests are not fresh image scans;
retain the scanner, database, platform and image identity when quoting results.

`mise run audit:host-tools` checks the repository's Mise pins and the running
Mise version against OSV. Use Mise 2026.11.12 or later. The report in
`.artifacts/mise-audit.json` includes lower and unrated findings and tools
Mise could not look up.
Use an isolated Trivy cache if another scan holds its lock; do not disable scans.

## CI coverage

CI runs source and context checks, plus pnpm, OSV, Trivy and Chrome audits.
Native Linux amd64 and arm64 runners build, run and scan every profile in Docker.
CI uploads vulnerability reports and OS SBOMs.
Runtime checks and scans require a successful build. A runtime-check failure
still allows scanning that built image, while keeping the job failed.

Pushes, pull requests and manual dispatch run the full CI workflow. Daily at
**00:00 UTC**, CI runs dependency audits and scans all images. Enable Dependabot
alerts only; do not enable automated update PRs.

## Releases

Before merging a version bump to `main`, run the CLI, Herdr, and Rex smoke tests
on an Apple silicon Mac from the release candidate and confirm they pass.

```sh
mise run test:smoke
```

This is a local release requirement. The Linux CI jobs cover the source, audits,
and images. The Apple silicon CI job additionally packages and verifies the native archive.

To request a release, manually increase the stable version in `package.json`
and add a nonempty `## X.Y.Z` section to `CHANGELOG.md`. PR checks validate the
version and release notes. Only a strict increase on a push to `main` publishes.

Publication requires green source, audit, image and package jobs. CI downloads
its own verified archive by artifact ID, checks its SHA-256, and verifies that
the `vX.Y.Z` tag points to the tested commit. Pinned Changelog Reader and GH
Release actions read the notes and publish the archive and manifest.

Enable immutable releases under **Settings → General → Releases**. CI verifies
the immutable release, tag and published checksums. Run `mise run test:release`
to exercise the release guards without publishing.

If publication fails, rerun the original version-bump workflow. If new code has
been merged, increase the version again and add a new changelog entry.
