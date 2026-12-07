# Changelog

## 0.3.0

- Use `--rex` to launch a sandbox in a dedicated Rex session and send messages
  through Rex. Use `--herdr` to launch in a Herdr space and use `hc`. Choose one
  integration per sandbox.
- Launch, start, and stop sandboxes from the Rex and Herdr command palettes.
  Launch asks whether to share a Git checkout and offers a searchable list of
  projects under the host's home folder or a folder you choose. The list works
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
- Updated the shared Wolfi `libexpat1` package to fix CVE-2026-124317 and
  CVE-2026-128241 on arm64 and amd64.
- Updated the shared Wolfi glibc and OpenSSL packages and Chrome
  `158.0.8127.107` with security fixes for both architectures.
- Updated host and image pnpm to `12.25.1`, which bundles the patched `tar 8.0.2`.
- Updated the host apko tool to `1.5.8` to fix CVE-2026-141356.

## 0.2.0

- New sandboxes run as UID 1000 with rootless Podman and Podman Compose.
  Host mounts remain opt-in. Use `--publish HOST_PORT:GUEST_PORT` to reach
  guest services from Mac loopback. Rebuild older images for nested container
  support or launch them with `--no-nested-containers`.
  See the [nested container guide](docs/usage.md#nested-containers).
- Updated Chrome to `158.0.8127.88` to fix CVE-2026-134401 and refreshed the
  Linux arm64 and amd64 archive hashes.
- Dependency audits now flag Medium or higher vulnerabilities. CI uses
  checksum-pinned mise `2026.11.12` to check locked tools against OSV. The
  Chrome audit checks published Linux security fixes.

## 0.1.0

Initial version of `agent-sandbox` for Apple silicon Macs using Apple's container runtime.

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
  No host checkout or credentials are mounted by default.
- Optional Herdr spaces and native hc parent reporting without a shared host socket.
- A copied installation that works after the source checkout moves.
  `--skill` prints bundled agent guidance; `--version` reports the CLI version.
- Locked image dependencies, formatting/lint checks, dependency audits, and
  Trivy scans in CI. Scheduled vulnerability checks run at 00:00 UTC.
- A live lifecycle test for subscription login, skills, worktree changes,
  a verified commit, durable host handoff, shell/exec, restart, and cleanup.

Codex SQLite databases stay guest-local. Goals and memory-processing state are
lost on deletion; shared transcript and memory files do not restore every record.
The host orchestrator must verify and save outcomes before teardown.
See [state ownership and handoff](docs/herdr.md#worker-handoff) for the reason and procedure.

Guest launches require Apple's runtime; Docker is supported for image builds and
scans in CI. The amd64 OpenCode image requires AVX2; arm64 is unaffected.
Opted-in writable mounts expose their contents to the guest agent.

In 0.1.0, Claude and OpenCode had no agent-specific host login reuse. The
0.3.0 release adds explicit login-file support; real-account access and renewal
remain unverified. Generic directory shares do not guarantee provider authentication.
Codex mounts only `auth.json` read-only into the container process. Guest refresh
cannot save credentials. Renew host login and stop/start a persistent sandbox
to reattach the file, or use an independent guest login. With `--rm`, export work
and save a verified handoff before stopping, then recreate the sandbox. Apple
still shares the auth file's parent directory with its VM.
