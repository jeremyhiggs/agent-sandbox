# Usage and installation details

Use this guide for command behavior and output. For the first build and launch,
see the [README](../README.md). For file access and host supervision, see
[sharing](sharing.md) and [Herdr](herdr.md).

- [Installation](#installation)
- [Command palettes](#command-palettes)
- [Create and use a sandbox](#create-and-use-a-sandbox)
- [Structured output](#structured-output)
- [Stop, restart, and delete](#stop-restart-and-delete)
- [Images](#images)
- [Google Antigravity](#google-antigravity)
- [Repository mise configuration](#repository-mise-configuration)

## Installation

`mise run install` copies the runtime, image recipes, locks and bundled guidance
to `~/.local/share/agent-sandbox`, and installs `~/.local/bin/agent-sandbox`.
Keep that bin directory on `PATH`. The source checkout can move or be removed;
re-run installation after updating the source.

The launcher uses its copied mise pins and restores the caller's working
directory. Node and Apple's CLI remain managed by mise; installation does not
copy their executables. It trusts the copied `mise.toml` and refuses to replace
an unrelated command or runtime directory. Keep project files elsewhere.

From another directory, or with custom destinations:

```sh
mise -C /path/to/agent-sandbox run install
mise run install -- --bin-dir /path/to/bin --install-dir /path/to/runtime
agent-sandbox --version
agent-sandbox --help
agent-sandbox --skill
```

`--skill` prints bundled workflow guidance without a separate skill installation.
The CLI version and the image's tool versions are independent.

## Command palettes

Run `mise run install` before configuring the [Rex](#configure-rex) or
[Herdr](#configure-herdr) palette.

### Launch and choose a checkout

Search the command palette for **Launch Agent Sandbox…**. Choose a program,
name the sandbox, and choose whether to share a Git checkout. Rex asks about
the checkout first. Herdr presents the options in one form.
[Herdr launch form](images/herdr-sandbox-launch.png)

- Select **Use current checkout** when the active local pane or space is in the
  project you want to share.
- Select **Enter checkout path…** in Rex or **Choose checkout folder…** in Herdr
  when you know the folder you want to share.
- Select **Load projects…** to search the host's home directory. Filter the
  list or use **Change search folder…** to search elsewhere. Manual selection
  and discovery also work without a focused pane, including in Rex on mobile.
- Choose **Launch without a checkout** in Rex or **Without a checkout** in Herdr
  to work in the guest's own filesystem.

![Rex checkout prompt with current checkout, manual path entry, project discovery, and a launch without sharing](images/rex-sandbox-checkout.png)

Discovery includes linked Git worktrees and independent nested checkouts. It
skips unreadable or broken repositories, Git submodules, hidden folders, and
common build and dependency folders. It skips `Library` when searching the
default home folder.

![Herdr Git checkout picker with a filter and controls to change the search folder](images/herdr-project-picker.png)

Shared checkouts are read/write. Choose **Use existing host login** separately
for any agent. Claude Code and OpenCode ask for a private login file. Launch opens
the workload in a dedicated Rex session or Herdr space. See
[file sharing and authentication](sharing.md).

![Herdr Claude Code launch form with the optional host login selected and a sample private login-file path](images/herdr-claude-login.png)

The launcher starts the Apple Container service when needed and builds a missing
bundled image before it creates the sandbox. A first launch can take a few
minutes. Herdr shows **Launching…** while it waits. The CLI reports the image
build on the terminal when you launch from the command line.

### Start or stop a sandbox

Search for **Start Agent Sandbox…** to list stopped sandboxes or **Stop Agent
Sandbox…** to list running sandboxes. Each integration shows the sandboxes it
manages. In Herdr, **Manage sandboxes…** in the launch form also opens the list.
Starting opens a shell. Stopping ends guest processes and keeps the guest's
files unless the sandbox was created with `--rm`.

After a successful launch, start, or stop, Rex displays a confirmation and
Herdr shows a success toast with the sandbox name.

![Herdr success toasts for creating, starting, and stopping sandboxes](images/herdr-sandbox-confirmations.png)

### Configure Rex

For Rex, add this line to `~/.config/rex/init.lua` (or the config selected by
`REX_CONFIG`), then run `rex config check` and `rex config reload`.

```lua
-- Agent Sandbox palette revision: 1
dofile(os.getenv("HOME") .. "/.local/share/agent-sandbox/palettes/rex.lua")()
```

When updating the Rex palette, change the revision comment in `init.lua` before
running `rex config reload`. Rex clients use changes to `init.lua` to decide when
to refresh their cached actions.

If you installed to custom locations, pass the absolute path to the
`agent-sandbox` command as the final argument and adjust the module path.

### Configure Herdr

For Herdr, install the palette mod. It uses `agent-sandbox` from the host's
`PATH` and launches the sandbox locally, including when viewing a remote space.

```sh
for suffix in '' -start -stop; do
  mod_dir="${HERDR_APP_HOME:-$HOME/.config/herdr-app}/mods/agent-sandbox$suffix"
  source_dir="$HOME/.local/share/agent-sandbox/palettes/herdr$suffix"
  mkdir -p "$mod_dir"
  cp "$source_dir/main.js" "$source_dir/mod.json" "$mod_dir/"
  if [ -n "$suffix" ]; then
    cp "$source_dir/launcher.js" "$mod_dir/"
  fi
  herdr-app check "$mod_dir"
done
```

## Create and use a sandbox

```sh
agent-sandbox run --name feature --agent codex --mount-git --mount-codex-auth
agent-sandbox shell --name feature --agent codex --terminal reviewer
agent-sandbox terminals --name feature
agent-sandbox attach --name feature --terminal reviewer
```

`run` creates a named sandbox. `shell` opens another terminal; `attach` reconnects
to one that already exists. Names use 1–50 lowercase letters, digits, hyphens or
underscores, starting with a letter or digit. Herdr limits names to 32 characters.
A bare CLI invocation prints help.

`run` and `start` start the Apple Container service when it is stopped. When
`run` selects a default profile whose image is missing locally, it builds it
from the pinned inputs before creating the sandbox. The first launch may take a
few minutes. The first-time installation commands set up the kernel and can
prebuild the images.

### Starting directory and settings

| Setting                         | Behavior                                                                                                        |
| ------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| No checkout mount               | Start in guest-local `/workspace`                                                                               |
| `--mount-git [PATH]`            | Share the current or selected checkout and start at its root, using the same absolute path as the host          |
| `--volume SOURCE:TARGET:ro\|rw` | Share a directory without changing the starting directory; mounting at `/workspace` supplies its contents there |
| `--cpus`, `--memory`            | Default to 4 CPUs and 4 GB RAM                                                                                  |
| `--home PATH`                   | Choose the host state/skills source; do not mount the whole home                                                |
| `--git-name`, `--git-email`     | Override Git author and committer names/emails at creation                                                      |
| `--dns IP` or `CONTAINER_DNS`   | Override the default `1.1.1.1` resolver for Apple builds and guests                                             |

A path inside a checkout selects its root. Checkout sharing requires host Git
and validated metadata. Mounts, resources, image and Herdr integration are fixed
at creation; `shell` and `start` reuse saved settings.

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

With `--mount-git`, the host resolves Git's effective author and committer identity
in that checkout. This includes repository settings, conditional includes and
`GIT_AUTHOR_*`/`GIT_COMMITTER_*` identity variables. The resolved names and email
addresses become guest environment variables, retained across `stop`/`start` and
used by new shells and agents. The shared repository config is not changed.

Use either flag to override that field for both author and committer, or use
both to choose a complete identity:

```sh
agent-sandbox run --name feature --agent codex --mount-git --git-name 'Example User' --git-email user@example.invalid
```

Without `--mount-git`, identity is set only by these explicit flags. If the host
has no configured identity, the launcher warns and leaves unavailable fields
unset rather than guessing a name or email. These settings do not provide GitHub
authentication or commit-signing keys. They are creation settings; create a new
sandbox to change the saved environment.

### Foreground and detached work

Shells and agents attach in the foreground by default and require a TTY. Detach
with Ctrl+Backslash. Exiting or detaching a terminal leaves the sandbox running.
Use another terminal for concurrent sessions.

`--detach` (`-d`) creates a managed hc terminal, prints its ID on stdout and
returns immediately. An attach hint goes to stderr. For host supervision, launch
directly from the supervising hc terminal with an initial prompt; follow the
[Herdr workflow](herdr.md#connect-a-sandbox).

For an attached session launched by Codex tools, use a PTY (`tty: true`) and a
short `yield_time_ms`, such as 1000. Retain the returned tool session ID to read
output or send input; the foreground launcher remains visible as a background
process in Codex.

### Rex supervision

Use `agent-sandbox run --name worker --rex` with a running local Rex server.
The launcher finds `rex` on `PATH` or in the standard macOS application bundles.
The launcher creates one named Rex session and starts the guest workload in a
pane. It returns immediately, including for `--exec`, and prints the pane's full
block ID. Choose either `--rex` or Herdr when creating a sandbox.

Open the named session in the Rex app for interactive use. From the host, use
`rex send -b BLOCK -- 'MESSAGE'` followed by `rex send-key -b BLOCK enter` to send
a follow-up. Ask the agent to report in its terminal, then read the reply with
`rex capture -b BLOCK --trim`. Rex handles the terminal from the host, and the
guest uses its standard input and output.

`shell` opens another pane in the same session. `stop` leaves the panes available
for reading output, and `start` opens a new pane in that session. Keep the Rex
session open for later launches. `delete` closes the session, as does stopping a
sandbox created with `--rm`.

`terminals --json` includes `rex_session`, `rex_server`, and Rex's `blocks`.
Launch results include the same session and server fields and use the full Rex
block ID for both `terminal` and `address`. Use `rex -S SERVER` to target the
recorded server explicitly. `run --rex --json` implies detached execution. For
JSON output on `shell` and `start`, pass `--detach`.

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

Put `--json` before `--exec` to reserve stdout for one result object. Progress,
build logs and foreground workload output stream to stderr without buffering.
JSON does not imply detached execution.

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

| Image                    | Agent CLI added                          |
| ------------------------ | ---------------------------------------- |
| `agent-sandbox:base`     | None; the launcher opens Bash by default |
| `agent-sandbox:codex`    | Codex                                    |
| `agent-sandbox:opencode` | OpenCode                                 |
| `agent-sandbox:claude`   | Claude Code                              |
| `agent-sandbox:agy`      | Google Antigravity CLI                   |

Every image includes mise, Node, pnpm, Git, Git LFS, gh, hc, agent-browser,
Chrome, Podman and `podman-compose`. No host browser or browser profile is
mounted. Agent CLIs are separated by profile. Install another CLI in the guest
before selecting it there.

`mise run build` builds all profiles and reuses the common layers. Build a
single profile with `agent-sandbox build --profile codex`. The launcher controls
the sandbox lifetime and initial workload, even with a custom `--image`.

The amd64 OpenCode image requires AVX2 and uses its standard x64 binary. Arm64
Apple silicon images are unaffected. See [OpenCode's installer](https://opencode.ai/v2/install)
for its vendor CPU selection behavior.

## Google Antigravity

Choose **Antigravity** in **Launch Agent Sandbox…** in Rex or Herdr, or run:

```sh
agent-sandbox run --name antigravity --agent agy
```

The launcher uses the checksum-pinned Antigravity CLI in `agent-sandbox:agy`
with automatic updates disabled. The first launch builds this image if it is
missing.

Antigravity runs in YOLO mode. The launcher passes
`--dangerously-skip-permissions` so the agent can act inside the guest without
asking for approval on each operation. This includes any checkout you choose
to share read/write.

Sign in inside the guest, or select **Use existing host login**. On the command
line, use `--use-host-login` (or `--copy-agy-auth`). Antigravity can refresh
the copied login inside the guest. See [Antigravity login](sharing.md#antigravity-login)
for details about the token file and macOS Keychain.

![Herdr launch dialog with Antigravity selected and Use existing host login unchecked](images/herdr-antigravity-launch.png)

## Repository mise configuration

Review the repository's configuration, then run `mise trust`, `mise install`
and its tasks inside the guest. Nothing is trusted or run automatically.
System package installation requires guest root. See the
[base-image guide](base-image.md#add-repository-dependencies) for APK commands.

The image omits npm, npx, compilers, make and development headers. See
[base-image dependency setup](base-image.md#add-repository-dependencies) for
examples and Wolfi compatibility limits. Guest additions persist across
stop/start; deletion removes them unless they were written to a shared path.
