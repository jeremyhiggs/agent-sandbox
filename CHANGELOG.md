# Changelog

We use [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and [SemVer](https://semver.org/).

## [0.5.0] - 2026-12-30

### Added

- Amber can load the Rex block from a pinned Agent Sandbox tag and use a
  separately installed, matching release package.
- Inspect a Rex sandbox's state, mounts, and login sharing from the block.
- Capture screenshots and video of the Rex block on Linux and Apple silicon.

### Changed

- Manage Rex sandboxes in a block on Rex Server 1.1 (preview 4 or later).
  Open it from the palette, a key binding, or `agent-sandbox ui` to launch,
  start, stop, or inspect a sandbox.
- Standalone Rex registration installs versioned Lua modules, migrates older
  managed entries, and verifies the action and block after reloading Rex.
- Pull requests run routine checks automatically. One approval per run gates
  clean packaging and native checks on Apple silicon and Linux x86_64.

### Security

- Updated Chrome for Testing to `159.0.8154.112` and Node.js to `26.15.1`.
- Updated host tools and Wolfi packages. Updated pnpm to `12.31.0` and removed
  the Trivy exception for the older bundled picomatch.

## [0.4.0] - 2026-12-16

### Added

- Packaged the CLI as a Node SEA binary with its image assets. Install with Mise on Apple silicon or Linux x86_64. Check the SHA-256 manifest.
- Added explicit `register rex` and `register herdr` commands. Repeat registration after switching releases.
- Added independent image semantic versions and a gate for changes to build inputs. Existing sandboxes keep their images.
- Added Back navigation, cached project discovery and manual refresh to both palettes.
- Added strict PR release checks and immutable publication of tested release assets.
- Added workflow security, code complexity, duplication and prose checks.
- Replaced the source installer with the same release archive used by CI.
- Added rootless Podman on Linux with Rex sessions, Herdr Core and nested containers.

### Changed

- Rex launches use two palettes, with optional name, checkout, and prompt changes. Agent launches use the host login by default, with an option to disable it.
- Pinned `passt` downloads to Debian Snapshot. The build checks each archive against its SHA-256 hash.

### Fixed

- Herdr checks that the registered transport matches the sandbox before launching a terminal.
- Rootless Podman provides a writable pnpm home with or without nested containers. Deleting a disposable sandbox tolerates Podman removing it first.

### Security

- Updated Chrome for Testing to `159.0.8154.107` for Linux arm64 and amd64 security fixes.
- Updated Node.js to `26.15.0` in the CLI binary and the shared Wolfi image.
  Scans of all five rebuilt Linux x86_64 profiles found no remaining Node issues.
  [Node.js security releases](https://nodejs.org/en/blog/vulnerability/december-2026-security-releases)
- Updated apko to `1.5.15` for CVE-2026-147385. Updated the Wolfi packages for
  GitHub CLI and Git LFS on both architectures for CVE-2026-97044.
  [Dependency audit policy](docs/reproducibility.md#vulnerability-checks)

## [0.3.0] - 2026-12-07

### Added

- Use `--rex` to launch a sandbox in a dedicated Rex session and send messages
  through Rex. Use `--herdr` to launch in a Herdr space and use `hc`. Choose one
  integration per sandbox.
- Launch, start, and stop sandboxes from the Rex and Herdr command palettes.
  Choose whether to share a Git checkout. Search for projects in your home folder or a folder you choose. The list works
  in Rex on mobile without a focused pane. Each successful action shows a
  confirmation with the sandbox name. See the [command palette guide](docs/usage.md#command-palettes).
- The launcher starts the Apple Container service on demand when creating or
  starting a sandbox. When a default profile image is missing, the launcher
  builds it before creating the sandbox.
- Use `--agent agy` or choose **Antigravity** in the palette to launch the
  checksum-pinned Google Antigravity CLI image. Optionally copy your host login
  into the guest with `--copy-agy-auth`.
- All four agents offer **Use existing host login** in both palettes, or
  `--use-host-login` on the CLI. Claude Code and OpenCode accept explicitly
  prepared login files with `--login-file PATH`; Codex keeps its read-only
  mount and Antigravity keeps its guest-local copy. See the
  [authentication guide](docs/sharing.md#authentication-limitations).
- Added Lua formatting and diagnostics to the standard development checks.
### Security

- Updated the shared Wolfi `libexpat1` package to fix CVE-2026-124317 and
  CVE-2026-128241 on arm64 and amd64.
- Updated the shared Wolfi glibc and OpenSSL packages and Chrome
  `158.0.8127.107` with security fixes for both architectures.
- Updated host and image pnpm to `12.25.1`, which bundles the patched `tar 8.0.2`.
- Updated the host apko tool to `1.5.8` to fix CVE-2026-141356.

## [0.2.0] - 2026-11-24

### Added

- New sandboxes run as UID 1000 with rootless Podman and Podman Compose.
  Host mounts remain opt-in. Use `--publish HOST_PORT:GUEST_PORT` to reach
  guest services from Mac loopback. Rebuild older images for nested container
  support or launch them with `--no-nested-containers`.
  See the [nested container guide](docs/usage.md#nested-containers).
### Security

- Updated Chrome to `158.0.8127.88` to fix CVE-2026-134401 and refreshed the
  Linux arm64 and amd64 archive hashes.
- Dependency audits now flag Medium or higher vulnerabilities. CI uses
  checksum-pinned mise `2026.11.12` to check locked tools against OSV. The
  Chrome audit checks published Linux security fixes.

## [0.1.0] - 2026-11-17

### Added

First release for Macs with an Apple chip. It uses Apple Container.

- Persistent, named sandboxes with foreground attachment, optional detach,
  independent terminals, shell/exec access, restart, and deletion.
- `--json` command results with sandbox/terminal metadata, structured errors and
  preserved foreground exit codes. Progress and workload output stay on stderr;
  managed JSON launches require `--detach` and interactive attachment stays in text mode.
- A Wolfi base with mise, pnpm, Git, GitHub CLI, hc, agent-browser, and Chrome.
  Separate Codex, OpenCode, and Claude Code images share that base.
- Dedicated `--mount-git`, `--mount-codex-auth`, and `--mount-skills` helpers,
  plus repeatable `--volume` / `-v` directory mounts with explicit guest targets and `ro`/`rw`
  access. Workloads start at the selected checkout root, or `/workspace` by default.
  By default, the guest gets no host checkout or login.
- Optional Herdr spaces and native hc parent reporting without a shared host socket.
- A copied installation that works after the source checkout moves.
  `--skill` prints bundled agent guidance; `--version` reports the CLI version.
- Locked image dependencies, formatting/lint checks, dependency audits, and
  Trivy scans in CI. Scheduled vulnerability checks run at 00:00 UTC.
- A live lifecycle test for subscription login, skills, worktree changes,
  a verified commit, durable host handoff, shell/exec, restart, and cleanup.

### Changed

Known limits in 0.1.0:

- Codex databases and agent state remain guest-local. Save verified results before deletion. See [worker handoff](docs/herdr.md#worker-handoff).
- Guest execution requires Apple Container. Docker supports image builds and scans. The amd64 OpenCode image requires AVX2.
- Host login reuse supported only Codex's read-only auth file, with refresh and VM-boundary limitations. See [authentication](docs/sharing.md#authentication-limitations).

[0.5.0]: https://github.com/jeremyhiggs/agent-sandbox/releases/tag/v0.5.0
[0.4.0]: https://github.com/jeremyhiggs/agent-sandbox/releases/tag/v0.4.0
[0.3.0]: https://github.com/jeremyhiggs/agent-sandbox/releases/tag/v0.3.0
[0.2.0]: https://github.com/jeremyhiggs/agent-sandbox/releases/tag/v0.2.0
