# Usage and installation details

For a quick start, see the [README](../README.md). For host access, see
[sharing](sharing.md). For supervision, see [Herdr](herdr.md) and [Rex](#rex-supervision).

- [Installation](#installation)
- [Command palettes](#command-palettes)
- [Create and use a sandbox](#create-and-use-a-sandbox)
- [Rex supervision](#rex-supervision)
- [Structured output](#structured-output)
- [Stop, restart, and delete](#stop-restart-and-delete)
- [Images](#images)
- [Google Antigravity](#google-antigravity)

## Installation

Install the macOS arm64 release using global Mise:

```sh
mise use -g github:jeremyhiggs/agent-sandbox@0.4.0
mise x -- agent-sandbox --version
```

Activate Mise or add its shims to `PATH`. To switch versions, run `mise use -g`
with the desired version and repeat palette registration.

Mise manages the launcher and its assets together. The launcher uses the release's
locked configuration and preserves your working directory. Builds write artifacts
to `~/Library/Caches/agent-sandbox/build`.

### Manual release installation

Download the macOS arm64 archive and `SHA256SUMS` for the same version from
[GitHub Releases](https://github.com/jeremyhiggs/agent-sandbox/releases). Verify
the checksum before extracting or running the executable:

```sh
shasum -a 256 -c SHA256SUMS
tar -xzf agent-sandbox-0.4.0-macos-arm64.tar.gz
./agent-sandbox-0.4.0-macos-arm64/agent-sandbox --version
```

Keep the extracted directory together. Add it to `PATH` or use the executable's
absolute path. You still need Mise and Git. Install on the Apple silicon Mac
running the sandboxes. Remote-host provisioning is not supported.

### Build from source for development

Clone the repository, review its Mise configuration, and build the same archive
used by CI:

```sh
mise trust
mise install
mise run setup
mise run package
```

The archive and `SHA256SUMS` are in `.artifacts/release/`. Follow the manual
installation steps above. Use `mise run test:package` to verify it.

## Command palettes

Install Agent Sandbox before explicitly registering the [Rex](#configure-rex) or
[Herdr](#configure-herdr) palette.

### Launch and choose a checkout

Search the command palette for **Launch Agent Sandbox…**. Choose a program,
name and checkout. Use **Back** to return to an earlier step or the command palette.

![Herdr launch form](images/herdr-sandbox-launch.png)

- Select **Use current checkout** when the active local pane or space is in the
  project you want to share.
- Select **Enter checkout path…** in Rex or **Choose checkout folder…** in Herdr
  when you know the folder you want to share.
- Select **Load projects…** to search your home directory. Filter the list or
  choose **Change search folder…**. Select **Refresh projects** to rescan.
  Discovery also works without a focused pane, including in Rex on mobile.
- Choose **Without a checkout** to work in the guest's own filesystem.

![Rex checkout prompt with current checkout, manual path entry, project discovery, and a launch without sharing](images/rex-sandbox-checkout.png)

Discovery includes linked worktrees and independent nested checkouts. It skips
broken repositories, unreadable folders, submodules, hidden folders and common
build or dependency folders. A default home search skips `Library`.

![Herdr Git checkout picker with a filter and controls to change the search folder](images/herdr-project-picker.png)

Shared checkouts are writable. If you select **Use existing host login**, Claude
Code and OpenCode require a private login file. See [authentication](sharing.md).
Herdr shows **Launching…** while the first image builds.

### Start or stop a sandbox

Search for **Start Agent Sandbox…** to list stopped sandboxes or **Stop Agent
Sandbox…** to list running sandboxes. Each integration shows the sandboxes it
manages. Herdr also has **Manage sandboxes…** in the launch form. Stopping an
`--rm` sandbox deletes it. See [lifecycle rules](#stop-restart-and-delete).

### Configure Rex

With Rex installed, register the palette:

```sh
mise x -- agent-sandbox register rex
```

Registration checks the configuration and reloads Rex if it is running.

### Configure Herdr

Register the Herdr palette. Sandboxes run locally, even from a remote space.

```sh
mise x -- agent-sandbox register herdr
```

For a manual installation, use the extracted executable's absolute path instead.

## Create and use a sandbox

```sh
agent-sandbox run --name feature --agent codex --mount-git --mount-codex-auth
agent-sandbox shell --name feature --agent codex --terminal reviewer
agent-sandbox terminals --name feature
agent-sandbox attach --name feature --terminal reviewer
```

Names use 1–50 lowercase letters, digits, hyphens or underscores. Start with a
letter or digit. Herdr limits names to 32 characters.

`run` and `start` start the Apple Container service if needed. The first launch
of a default image builds it from pinned inputs. Later launches reuse it. See
[Images](#images) for versioning and custom images.

### Starting directory and settings

| Setting                       | Behavior                                |
| ----------------------------- | --------------------------------------- |
| `--cpus`, `--memory`          | Default to 4 CPUs and 4 GB RAM          |
| `--home PATH`                 | Select the host state and skills source |
| `--dns IP` or `CONTAINER_DNS` | Override the default `1.1.1.1` resolver |

Mount `/workspace` to supply its contents, or use `--mount-git` to start at a
checkout root. Otherwise, the working directory is guest-local `/workspace`.
See [mount rules](sharing.md#available-mounts). Mounts, resources, image and Herdr
integration are fixed at creation. `shell` and `start` reuse them.

`--agent` selects the initial image and program at creation. On an existing
sandbox it selects only a program, which must already be installed there.
`--prompt TEXT` supplies its initial prompt and requires `--agent`; it cannot
combine with `--exec`.

### Nested containers

The base image includes Podman, Podman Compose and pasta. New sandboxes run as
UID 1000 by default, with access to the guest's TUN device. Apple Container's
default `/proc` and `/sys` path restrictions are relaxed for nested namespaces.
Host mounts are opt-in and retain their configured read/write access. Podman
runs inside the Apple Linux VM and uses the guest's own image store.

```sh
agent-sandbox run --name nested --agent codex --mount-git --publish 8080:8080
```

Within the guest, run `podman build`, `podman run` or `podman-compose up -d`
from the checkout. For a service listening on port 80 in an inner container,
use `podman run -p 8080:80 IMAGE` or the Compose port mapping `"8080:80"`.
Codex and other guest processes can then reach `http://127.0.0.1:8080`.
The optional `--publish 8080:8080` on the outer sandbox also forwards that
guest port to `http://127.0.0.1:8080` on the Mac. For host access, let Podman
bind the published guest port on the guest network interface. A mapping such
as `127.0.0.1:8080:80` limits access to the guest itself. Use guest ports
above 1023.

The outer CPU and memory allocations apply to the entire guest. Inner cgroups
are disabled. Images and volumes persist across sandbox stop and start. Port
forwarding is set when the sandbox is created. For an older or custom image,
use `--no-nested-containers` to create a guest with the image's default user and
Apple Container's default path restrictions. Existing sandboxes keep their
creation settings.

### Git commit identity

With `--mount-git`, the launcher uses the checkout's effective Git author and
committer names and emails. This includes conditional Git config and identity
environment variables. It sets guest environment variables without editing the
shared Git configuration.

Use either flag to override that field for both author and committer, or use
both to choose a complete identity:

```sh
agent-sandbox run --name feature --agent codex --mount-git --git-name 'Example User' --git-email user@example.invalid
```

Without `--mount-git`, set identity with the explicit flags. The launcher warns
if the host identity is missing and leaves those fields unset. Identity does not
provide GitHub authentication or signing keys. Create a new sandbox to change it.

### Foreground and detached work

Shells and agents attach in the foreground by default and require a TTY. Detach
with Ctrl+Backslash. Use `shell` for concurrent sessions.

`--detach` (`-d`) creates a managed hc terminal, prints its ID on stdout and
returns immediately. An attach hint goes to stderr. For host supervision, launch
directly from the supervising hc terminal with an initial prompt; follow the
[Herdr workflow](herdr.md#connect-a-sandbox).

For an attached session launched by Codex tools, use `tty: true` and a short
`yield_time_ms`. Retain the returned tool session ID for input and output.

### Rex supervision

Use `agent-sandbox run --name worker --rex` with a running local Rex server.
The launcher finds `rex` on `PATH` or in the macOS app bundle. It opens a pane in
a named session, returns immediately and prints the block ID.

Open the named session in the Rex app for interactive use. From the host, use
`rex send -b BLOCK -- 'MESSAGE'` followed by `rex send-key -b BLOCK enter` to send
a follow-up. Ask the agent to report in its terminal, then read the reply with
`rex capture -b BLOCK --trim`. Rex handles the terminal from the host, and the
guest uses its standard input and output.

`shell` opens another pane in the same session. `stop` leaves the panes available
for reading output, and `start` opens a new pane in that session. Keep the Rex
session open for later launches. `delete` closes the session, as does stopping a
sandbox created with `--rm`.

`terminals --json` includes `rex_session`, `rex_server` and `blocks`. Launch
results use the full block ID for `terminal` and `address`. Use `rex -S SERVER`
to target the recorded server. For JSON output on `shell` and `start`, pass
`--detach`; `run --rex --json` does not need it.

### Run a custom command

```sh
agent-sandbox shell --name feature --exec pnpm test
agent-sandbox shell --name feature --exec sh -lc 'mise trust && mise install && mise run test'
```

Put launcher options before `--exec`: every argument after it belongs literally
to the workload. Select a shell explicitly for pipes, expansion or other shell
syntax.

Outside Rex, without `--detach` or `--herdr-space`, custom commands run directly through
`container exec`, preserving stdin, output and exit code with no hc execution
timeout. Either option selects a managed hc terminal instead.

## Structured output

Put `--json` before `--exec`. Stdout contains one result object. Progress, build
logs and foreground workload output stream to stderr. JSON does not imply detach.

```sh
agent-sandbox run --name worker --agent codex --detach --json
agent-sandbox terminals --name worker --json
agent-sandbox shell --name worker --json --exec node --test
agent-sandbox status --json
agent-sandbox stop --name worker --json
```

A detached launch returns this shape; IDs vary:

```json
{
  "command": "run",
  "ok": true,
  "exit_code": 0,
  "data": {
    "name": "worker",
    "detached": true,
    "terminal": "t1",
    "address": "worker/t1"
  }
}
```

| Command                 | `data` contents                                                                    |
| ----------------------- | ---------------------------------------------------------------------------------- |
| `run`, `start`, `shell` | `name`, `detached`, and, for managed terminals, `terminal` and qualified `address` |
| `terminals`             | `name` and terminal-list fields from hc or Rex                                     |
| `status`                | `sandboxes` containing `name` and `state`                                          |
| `stop`, `delete`        | `name` after the action completes                                                  |
| `build`                 | `engine`, `profile`, `image`                                                       |
| `scan`                  | `engine`, `image`, retained `report` path                                          |
| `register`              | Registration result in `message`                                                   |
| `--help`, `--skill`     | Guidance in `text`                                                                 |
| `--version`             | Package `name` and `version`                                                       |

Managed JSON launches require explicit `--detach` except for `run --rex`.
Direct foreground `--exec` accepts piped input and keeps
the workload's exit code. Interactive `attach --json` returns a structured error
before runtime access; use plain `attach` or `terminals --json` instead.

Launcher errors return `ok: false`, `exit_code: 1` and `error.message`. Completed
foreground workloads return their actual exit code, with `ok: false` for nonzero
exits. Vulnerability-gate failures retain `data.report`.
Scan policy findings return exit 42. Scanner execution errors preserve their
native exit status; see [scan coverage](verification.md#reports-and-scan-coverage).

Use `data.address` with host hc when `--herdr` registration is enabled; otherwise
address guest terminals through `container exec`. See [Herdr supervision](herdr.md).
Without `--json`, detached launches print a bare terminal ID and `terminals`
prints the terminal manager's JSON directly, without an envelope.

## Stop, restart, and delete

```sh
agent-sandbox status
agent-sandbox stop --name feature
agent-sandbox start --name feature --agent codex
agent-sandbox delete --name feature
```

| Action                    | Guest processes and files                               |
| ------------------------- | ------------------------------------------------------- |
| Exit or detach a terminal | Other terminals and the sandbox keep running            |
| `stop`                    | End processes and retain the guest filesystem           |
| `start`                   | Open a new shell or agent; do not restore old processes |
| `delete`                  | Destroy guest-local tools, logins and session state     |

Host files in writable shares survive deletion with the changes made to them.
Management commands operate only on sandboxes owned by this launcher.

Add `--rm` at creation to delete the guest filesystem when the sandbox stops,
including on explicit `stop`. Exiting one terminal does not stop it. Before
deletion or stopping an `--rm` guest, export local work and save a
[verified handoff](herdr.md#worker-handoff).

## Images

| Profile    | Agent CLI added                          |
| ---------- | ---------------------------------------- |
| `base`     | None; the launcher opens Bash by default |
| `codex`    | Codex                                    |
| `opencode` | OpenCode                                 |
| `claude`   | Claude Code                              |
| `agy`      | Google Antigravity CLI                   |

Each profile has its own version, independent of the launcher. Tags use
`agent-sandbox:PROFILE-vVERSION-ARCH-INPUT_HASH`. The launcher builds a new image
when the pinned inputs change. Existing sandboxes keep their original images.
Use `agent-sandbox build --profile PROFILE --json` to build and print its tag.
The launcher does not delete older images automatically.

Every image includes mise, Node, pnpm, Git, Git LFS, gh, hc, agent-browser,
Chrome, Podman and `podman-compose`. No host browser or browser profile is
mounted. Agent CLIs are separated by profile. Install another CLI in the guest
before selecting it there.

From the source checkout, `mise run build` builds all profiles. Use `--image TAG`
to select a custom image at creation.

Review the repository's Mise configuration before you trust it. Install
project-specific tools inside the guest. See [base-image dependency setup](base-image.md#add-repository-dependencies).

The amd64 OpenCode image requires AVX2 and uses its standard x64 binary. Arm64
Apple silicon images are unaffected. See [OpenCode's installer](https://opencode.ai/v2/install)
for its vendor CPU selection behavior.

## Google Antigravity

Choose **Antigravity** in **Launch Agent Sandbox…** in Rex or Herdr, or run:

```sh
agent-sandbox run --name antigravity --agent agy
```

The `agy` profile pins the CLI and disables automatic updates. Antigravity runs
without guest permission prompts. This includes writable checkouts you share.

See [Antigravity login](sharing.md#antigravity-login) for login options.

![Herdr launch dialog with Antigravity selected and Use existing host login unchecked](images/herdr-antigravity-launch.png)
