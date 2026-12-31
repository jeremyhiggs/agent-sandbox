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

Use global Mise to install the CLI on Linux x86_64 or Apple silicon.
On Linux, [set up rootless Podman](#linux-x86_64) first.

```sh
mise use -g github:jeremyhiggs/agent-sandbox@0.5.0
mise x -- agent-sandbox --version
```

Activate Mise or add its shims to `PATH`. To switch versions, run
`mise use -g` with the version you want. Update your terminal integration
after switching versions.

Mise keeps the CLI and its image assets together. The CLI includes Node.js.
It runs container tools with the release’s locked Mise config and keeps
your working directory. On macOS, builds use `~/Library/Caches/agent-sandbox/build`.

### Manual release installation

Download the archive for your host and `SHA256SUMS` from the same
[GitHub release](https://github.com/jeremyhiggs/agent-sandbox/releases).
The manifest covers both platforms. Run these commands in the download
folder to check your archive before you unpack it.

```sh
case "$(uname -sm)" in
  "Darwin arm64") target=macos-arm64 ;;
  "Linux x86_64") target=linux-x64 ;;
  *) exit 1 ;;
esac
name="agent-sandbox-0.5.0-$target"
awk -v file="$name.tar.gz" '$2 == file' SHA256SUMS |
  if [ "$target" = linux-x64 ]; then
    sha256sum -c -
  else
    shasum -a 256 -c -
  fi &&
  tar -xzf "$name.tar.gz" &&
  "./$name/agent-sandbox" --version
```

Keep the extracted directory together. Add it to `PATH` or use the executable's
absolute path. Install Mise and Git on the host that runs the sandboxes.

### Build from source for development

Clone the repo. Read its Mise config, then build the same archive as CI:

```sh
mise trust
mise install
mise run setup
mise run package
```

Find the archive and `SHA256SUMS` in `.artifacts/release/`. Follow the install
steps for your host. Use `mise run test:package` to check the archive.

### Linux x86_64

Install Git, Mise 2026.11.12 or later, and Podman on the host.
Use a regular account with subordinate UID and GID ranges in `/etc/subuid`
and `/etc/subgid`. The host needs rootless networking and cgroup v2
resource controls. Nested containers need access to `/dev/net/tun` and at least
65,536 subordinate IDs of each kind. Check that your SELinux policy allows
access to the device. If you cannot meet these requirements, use
`--no-nested-containers`.

Check that Podman runs as your user.

```sh
podman --remote=false info --format '{{.Host.Security.Rootless}}'
```

Once the command prints `true`, [install the release](#installation)
or [build from source](#build-from-source-for-development).
Keep the build files with the executable. The CLI caches builds in
`$XDG_CACHE_HOME/agent-sandbox/build` or `~/.cache/agent-sandbox/build`.

The CLI always uses local Podman, even if you set a remote connection.
By default, hc runs terminals in the guest. See [how to share a file-backed login](sharing.md).

**Check mount access before launch.** Podman maps guest UID and GID 1000
to your host UID and primary GID. The guest does not inherit your other
groups. Choose paths your user or primary group can access.

The launcher preserves file modes and SELinux labels. On hosts that enforce
SELinux, check that each label lets the guest read the source. Writable
mounts also need a label that allows writes. Include the linked worktree’s
common Git directory and shared login files in these checks. Use dedicated
folders and ask your host administrator about local policy.
See [Podman volume labeling](https://docs.podman.io/en/stable/markdown/podman-run.1.html#volume-v-source-volume-host-dir-container-dir-options).

**Install tools in the guest.** Review the checkout’s Mise config first.
If you trust it, run `mise trust` and `mise install --locked` in the guest.
Mise installs the pinned tools. They survive a sandbox restart.

## Codex discovery

The release includes a skill. Make it available to Codex under your user
skills folder, then start a new Codex session and invoke `$agent-sandbox` to
check discovery. Run the following once after the launcher is on `PATH`.

```sh
mkdir -p "$HOME/.agents/skills/agent-sandbox"
(set -C; agent-sandbox --skill > "$HOME/.agents/skills/agent-sandbox/SKILL.md")
```

If the file exists, compare it with `agent-sandbox --skill` before updating it.
See [how Codex discovers skills](https://developers.openai.com/codex/skills).

## Command palettes

The Herdr palette uses the [registered Herdr integration](#configure-herdr).
Search for **Launch Agent Sandbox…** to choose a program and checkout.

![Herdr launch form](images/herdr-sandbox-launch.png)

Choose **Use current checkout** to share the active Git checkout read/write.
Use **Choose checkout folder…** to select a different checkout. You can load
or refresh the project list, change its search folder, or launch with guest
files only. The search skips hidden folders, submodules and dependency folders.

Herdr offers **Use existing host login** as an option and shows **Launching…**
while the first image builds. See [authentication and mount rules](sharing.md).
For an existing sandbox, use **Manage sandboxes…** or the **Start Agent Sandbox…**
and **Stop Agent Sandbox…** actions.

### Configure Herdr

Put `hc` on `PATH` to use `--herdr --detach` with Herdr Core. The palette and space picker also need `herdr-app`. Sandboxes run on the local host, even from a remote space.

```sh
mise x -- agent-sandbox register herdr
```

If you unpacked the archive by hand, use the full path to its launcher.

## Create and use a sandbox

```sh
agent-sandbox run --name feature --agent codex --mount-git --mount-codex-auth
agent-sandbox shell --name feature --agent codex --terminal reviewer
agent-sandbox terminals --name feature
agent-sandbox attach --name feature --terminal reviewer
```

Names use 1–50 lowercase letters, digits, hyphens or underscores. Start with a
letter or digit. Herdr limits names to 32 characters.

On macOS, `run` and `start` bring up Apple Container if needed.
The first launch builds a missing default image from pinned inputs.
Later launches reuse it. See
[Images](#images) for versioning and custom images.

### Starting directory and settings

| Setting              | Behavior                                |
| -------------------- | --------------------------------------- |
| `--cpus`, `--memory` | Default to 4 CPUs and 4 GB RAM          |
| `--home PATH`        | Select the host state and skills source |
| `--dns IP`           | Set a resolver for the sandbox          |

Podman uses the host resolver settings by default. Apple Container uses
`CONTAINER_DNS` or `1.1.1.1` when you omit `--dns`.

Mount `/workspace` to supply its contents, or use `--mount-git` to start at a
checkout root. Otherwise, the working directory is guest-local `/workspace`.
See [mount rules](sharing.md#available-mounts). The launcher sets mounts, resources, image and Herdr integration at creation. `shell` and `start` reuse them.

`--agent` selects the initial image and program at creation. On an existing
sandbox it selects only a program that the guest already has.
`--prompt TEXT` supplies its initial prompt and requires `--agent`; it cannot
combine with `--exec`.

### Loopback ports

Set `--publish 8080:8080` when you create the sandbox. In the guest,
bind the TCP service to its network interface or to `0.0.0.0`.
On the host, open `http://127.0.0.1:8080`. The host binds the port to loopback only.

### Nested containers

New sandboxes support nested containers on both platforms. The base image
includes Podman, Podman Compose and pasta. New sandboxes run as
UID 1000 by default, with access to the guest's TUN device. Podman stores images in the guest. Host mounts keep the access you chose.

- On macOS, Apple Container relaxes its `/proc` and `/sys` rules inside the VM.
- On Linux, the sandbox shares the host kernel. The launcher unmasks `/proc/*` and passes the TUN device to the guest. It keeps SELinux and seccomp policies in place. Inner containers share the sandbox hostname and use VFS storage. Images that need a UID or GID above 64536 may fail to unpack.

```sh
agent-sandbox run --name nested --agent codex --mount-git --publish 8080:8080
```

Within the guest, run `podman build`, `podman run` or `podman-compose up -d`
from the checkout. For a service listening on port 80 in an inner container,
use `podman run -p 8080:80 IMAGE` or the Compose port mapping `"8080:80"`.
Codex and other guest processes can then reach `http://127.0.0.1:8080`.
The optional `--publish 8080:8080` on the outer sandbox also forwards that
guest port to `http://127.0.0.1:8080` on the host. For host access, let Podman
bind the published guest port on the guest network interface. A mapping such
as `127.0.0.1:8080:80` limits access to the guest itself. Use guest ports
above 1023.

The outer CPU and memory allocations apply to the entire guest. The launcher turns off inner cgroups. Images and volumes survive stop and start. Choose port forwarding when you create the sandbox. Use `--no-nested-containers` to keep the runtime’s default path restrictions and skip TUN setup. On Linux, the guest still runs as UID 1000. On macOS, it uses the image’s default user. Existing sandboxes keep their creation settings.

### Git commit identity

With `--mount-git`, the launcher gets the checkout's Git author and committer names and emails. It respects conditional Git config and identity variables. It sets guest variables. It does not edit shared Git config.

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
`yield_time_ms`. Keep the returned tool session ID for input and output.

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

#### Agent Sandbox block

The block needs Rex Server 1.1 (preview 4 or later). The server must listen
only on Unix sockets. Choose standalone registration or Amber.

##### Standalone registration

Register the block after you install or upgrade the launcher. This replaces
the old palette forms.

```sh
mise x -- agent-sandbox register rex
```

Registration writes two Lua modules beside the Rex config entry point. A
0.5.0 install uses these files under `~/.config/rex/`.

```text
init.lua
agent_sandbox_0_5_0.lua
agent_sandbox_control_0_5_0.lua
```

The launcher carries the Lua source. The installer adds this section to
`init.lua` and replaces earlier Agent Sandbox registrations when it finds
their managed markers.

```lua
-- agent-sandbox:start
require("agent_sandbox_0_5_0").setup{}
rex.plugin({ name = "agent-sandbox-control", module = "agent_sandbox_control_0_5_0" })
-- agent-sandbox:end
```

Keep custom bindings outside the markers. Keep edits out of the generated
modules. Register again after moving or upgrading the launcher. Registration
replaces generated files when they change and leaves old versions available.
A symlink to `init.lua` stays in place. Rex loads the modules from the
directory that contains the symlink.

The default registration reloads the local server and checks the action
and block. If Rex is offline, it loads the files on its next start. To test
an alternate `REX_CONFIG`, use a separate directory. Registration skips
reload in this mode. Reload the server that reads the alternate config.

##### Amber registration

Set up [Amber 0.2.5](https://github.com/rawnly/amber/releases/tag/v0.2.5)
on the Rex server. [Install an Agent Sandbox release](#installation) with
Amber support for Apple silicon or Linux x86_64. Keep the full package together.
A symlink to the launcher can point into that package.

Add this entry to the existing Amber `plugins` list, with the exact tag that
matches the installed release. Amber loads `rex/agent_sandbox.lua` from the
`packages/rex` subdirectory.

```lua
{
  "jeremyhiggs/agent-sandbox",
  version = "vX.Y.Z",
  subdir = "packages/rex",
  main = "agent_sandbox",
  -- opts = { launcher = "/absolute/path/to/agent-sandbox" },
},
```

Put `rex` and `agent-sandbox` on the Rex server's `PATH`. Set
`opts.launcher` to an absolute path or symlink to the release binary.
The block runs the resolved binary. Set any runtime environment variables
on the Rex server. A wrapper used to find the binary runs only during setup.
If the server cannot find `rex`, Amber skips registration and reports the
error in `amber list`.
For an existing standalone setup, remove the section from
`-- agent-sandbox:start` through `-- agent-sandbox:end` before you reload.
Keep custom bindings. You can leave the generated Lua modules in place.

Run `rex config reload` so Amber sees the entry, then run `amber install`.
Amber checks out the Lua from the pinned tag and reloads Rex. Install release
archives separately. Amber setup checks the launcher and its version before
registering the action and block. Run `agent-sandbox plugin-info --json` to
check the launcher and its package directory.

To upgrade, install the new release in its own directory. Update
`opts.launcher` or the server's launcher link and change the pinned tag to
the same version. Run `rex config reload`, then run
`amber update jeremyhiggs/agent-sandbox@packages/rex`. Amber reloads Rex
after the checkout changes. The block can be unavailable during the upgrade
while the installed launcher and checkout have different versions. If it
stays unavailable, use `amber list` and `agent-sandbox plugin-info --json` to
compare versions. Complete the update or restore the previous launcher and
tag, then reload and update Amber again.
To switch back to standalone registration, remove the Amber entry before
running `agent-sandbox register rex`.

##### Open the block

Choose **Agent Sandbox…** from the Rex command palette to open the block
over the current tab. From a Rex terminal on the host, run `agent-sandbox ui`
to open it in a split instead. From another host shell, pass `--session`
with the ID from `rex ls --json`.

For a keyboard shortcut, bind the same action in Rex's `init.lua`. The
optional `screen` opens `launch`, `start`, `stop`, or `inspect`. The block
still handles launch choices and stop confirmation.

```lua
rex.bind("ctrl+shift+s", "open_agent_sandbox", { screen = "launch" })
```

Use the arrow keys and **Enter** to choose an action. **Ctrl+Q** closes the
block from any screen. **Esc** cancels a prompt or closes the main menu.
Start and Stop show counts for stopped and running sandboxes on this Rex
server. The menu skips actions with a count of zero. Press **Ctrl+R** to
refresh the counts.

Choose a program, review its settings, then select **Launch sandbox**.
**Checkout** starts with the Git checkout in the focused terminal, if one
exists. **RW** means the sandbox can write to your host files. Select
**Checkout** to choose **None**, enter a path or browse other projects.
**Sandbox name** lets you edit the name. Clear the field to use the suggested
name again.

Nested containers start off. Agent programs start with **Host login in agent**
enabled. Turn it off to sign in inside the guest. Shell never shares a login.
For a first launch without host files, choose **Shell** and set **Checkout**
to **None**. The first launch may need to build the image.

On Linux, **Inspect this sandbox** appears in the Rex session of a single
managed sandbox. The block shows the mounts reported by
Podman, the recorded login-sharing mode and whether stopping keeps guest files.
Older sandboxes show **Unknown** for login sharing. Press **r** to refresh.

### Run a custom command

```sh
agent-sandbox shell --name feature --exec pnpm test
agent-sandbox shell --name feature --exec sh -lc 'mise trust && mise install && mise run test'
```

Put launcher flags before `--exec`. Every argument after it goes straight to the program. Use a shell for pipes, expansion or other shell syntax.

Outside Rex, custom commands use `container exec` if you omit `--detach` and `--herdr-space`. This keeps stdin, output and exit code. No hc timeout applies. Either flag selects a managed hc terminal instead.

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
exits. Vulnerability-gate failures keep `data.report`.
Findings that block the scan return exit 42. Scan errors keep the scanner's exit code. See [what the scans cover](verification.md#reports-and-scan-coverage).

Use `data.address` with host hc when you use `--herdr`; otherwise
address guest terminals through `container exec`. See [Herdr supervision](herdr.md).
Without `--json`, detached launches print just the terminal ID. `terminals` prints raw JSON from the terminal manager.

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
| `stop`                    | End processes and keep the guest filesystem             |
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

Every image includes mise, Node.js 26, pnpm, Git, Git LFS, gh, hc, agent-browser,
Chrome, Podman and `podman-compose`. The launcher mounts no host browser or profile. Each image profile has its own agent CLI. Install another CLI in the guest
before selecting it there.

From the source checkout, `mise run build` builds all profiles. Use `--image TAG`
to select a custom image at creation.

Read the repo's Mise config before you trust it. Install the tools your repo needs in the guest. See [how to add tools](base-image.md#add-repository-dependencies).

The amd64 OpenCode image requires AVX2 and uses its standard x64 binary. This does not affect Apple silicon. See [OpenCode's installer](https://opencode.ai/v2/install) for how it picks a CPU build.

## Google Antigravity

Choose **Antigravity** in **Launch Agent Sandbox…** in Rex or Herdr, or run:

```sh
agent-sandbox run --name antigravity --agent agy
```

The `agy` profile pins the CLI and turns off updates. Antigravity runs without guest prompts for permission, even in a shared writable checkout.

See [how to sign in](sharing.md#antigravity-login).

![Herdr launch dialog with Antigravity selected and Use existing host login unchecked](images/herdr-antigravity-launch.png)
