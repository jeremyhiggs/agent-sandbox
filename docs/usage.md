# Use Agent Sandbox

Choose where to work. The [Rex block](#rex-supervision) and [Herdr palette](#herdr)
open a sandbox in your terminal app. The [CLI](#create-and-use-a-sandbox)
works from a host shell or a script.

- [Install or upgrade](#installation) · [Use Amber](#amber-registration)
- [Launch in Rex](#rex-supervision) · [Keyboard shortcuts](#keyboard-shortcuts)
- [Launch in Herdr](#herdr) · [Use the CLI](#create-and-use-a-sandbox)
- [Configure a sandbox](#configuration) · [Set a Git identity](#git-commit-identity)
- [Save work, stop or delete](#stop-restart-and-delete)
- [Build and scan images](#images) · [Read JSON results](#structured-output)
- [Troubleshoot](#troubleshooting) · [Other install methods](#other-install-methods)

## Installation

Install Git and [Mise](https://mise.jdx.dev) 2026.11.12 or later on the host.
Use Apple Container on an Apple silicon Mac. On Linux, check
[rootless Podman](#linux-x86_64) first.

```sh
mise use -g github:jeremyhiggs/agent-sandbox@0.5.0
mise x -- agent-sandbox --version
```

Activate Mise or put its shims on `PATH`. The package includes Node.js.
To upgrade, repeat the commands with the new version. Register your app
again or [update Amber](#amber-registration). Existing guests keep their images.

### Linux x86_64

Run Podman as a regular user with rootless networking, cgroup v2 controls
and subordinate IDs in `/etc/subuid` and `/etc/subgid`. This check must print
`true`.

```sh
podman --remote=false info --format '{{.Host.Security.Rootless}}'
```

Podman maps guest user 1000 to your host user and primary group. Check file
modes and SELinux labels for each share, including linked worktree metadata.
The guest does not inherit extra groups. [Nested containers](#nested-containers)
need access to `/dev/net/tun` and at least 65,536 subordinate user and group IDs.
Use `--no-nested-containers` if these are missing.

## Rex supervision

Use Rex Server 1.1 preview 4 or later with local Unix sockets only.
Choose [standalone registration](#standalone-registration) or [Amber](#amber-registration).

### Standalone registration

```sh
mise x -- agent-sandbox register rex
```

This adds a managed section to `~/.config/rex/init.lua`, writes two Lua
modules beside it and reloads the local server. Keep your bindings outside
the managed section. Run the command again after moving the launcher.
If you set `REX_CONFIG`, reload the server that reads that file yourself.

### Amber registration

**Amber 0.2.5 installs the Lua plugin only.** The Rex host also needs the
matching launcher, Dockerfile, image recipes, lockfiles and scripts.
Keep the full package together. A symlink to its executable works.

1. [Install the matching release](#installation) with Mise or
   [unpack its archive](#manual-release-installation). Skip `register rex`.
   If you used it before, remove only the lines from `-- agent-sandbox:start`
   through `-- agent-sandbox:end` in Rex's `init.lua`.
2. Add this to the `plugins` list in your existing [Amber](https://github.com/rawnly/amber)
   setup. Replace `vX.Y.Z` with the matching release tag that includes the plugin.

   ```lua
   {
     "jeremyhiggs/agent-sandbox",
     version = "vX.Y.Z",
     subdir = "packages/rex",
     main = "agent_sandbox",
     -- opts = { launcher = "/absolute/path/to/agent-sandbox" },
   },
   ```

3. Put `rex` and `agent-sandbox` on the Rex server's `PATH`. If Rex cannot
   find the launcher, set `opts.launcher` to its absolute path. Check the
   package and load the plugin.

   ```sh
   agent-sandbox plugin-info --json
   rex config reload
   amber install
   amber list
   ```

To upgrade, install the new package and update the tag and launcher path.
Run `rex config reload`, then `amber update jeremyhiggs/agent-sandbox@packages/rex`.
Remove the Amber entry before switching back to standalone registration.

### Launch from a terminal pane

1. Focus a terminal in your project. Choose **Agent Sandbox…** in the Rex
   command palette, then **Launch a sandbox**. **Program** starts with
   the agent Rex reports for that pane. If the pane has no agent, Agent Sandbox
   checks the other local panes in the same session. It selects **Shell** if
   it finds no supported agent or more than one distinct agent there.
   Press Enter on **Program** to change it.
2. **Checkout** uses the Git root of the pane's current directory. Outside
   a checkout it defaults to **None**. **RW** allows edits to files and Git
   metadata. Choose **None**, enter a path or choose another project.
3. Check **Host login in agent**. It starts on for agents. Turn it off to
   sign in inside the guest. For Claude Code or OpenCode, supply a
   [login file](sharing.md#claude-code-and-opencode-login-files) to share a login.
4. Edit the [settings](#configuration) you need. Choose **Launch sandbox**,
   then open the named session in Rex. The first run builds the image if needed.

For a guest without host shares, set **Program** to **Shell** and **Checkout** to **None**
and leave **Sharing and ports** at its defaults.

### Keyboard shortcuts

| Key    | Action in Agent Sandbox                                          |
| ------ | ---------------------------------------------------------------- |
| ↑ / ↓  | Select an active row or scroll the inspector                     |
| Enter  | Open a menu, toggle a setting, save a field or confirm an action |
| Esc    | Cancel an edit, go back one level or close the main menu         |
| Ctrl+Q | Close the block and return focus to the previous pane            |
| Ctrl+R | Refresh sandbox counts, the project list or the inspector        |

Type in the project list to filter it. To open the block in a split,
run `agent-sandbox ui` in Rex. From another host shell, add `--session ID`
using an ID from `rex ls --json`. To bind a launcher key, add this to
`init.lua`. The optional screen can be `launch`, `start`, `stop` or `inspect`.

```lua
rex.bind("ctrl+shift+s", "open_agent_sandbox", { screen = "launch" })
```

### Manage a Rex sandbox

Start and Stop show counts for this server. The block skips empty lists.
Select a running sandbox and confirm **Stop sandbox**, or choose a stopped
one to start a new shell. On Linux, open **Inspect this sandbox** in its
own session to review mounts, login sharing and what a stop will delete.

```sh
agent-sandbox run --name worker --rex
agent-sandbox shell --name worker
agent-sandbox terminals --name worker --json
```

The launch returns a block ID. Each new shell opens a pane in the same
session. Keep it open for restarts. Use `rex send -b BLOCK -- 'MESSAGE'`
and `rex send-key -b BLOCK enter` to send input. Read the result with
`rex capture -b BLOCK --trim`. Replace `BLOCK` with the full ID.

## Herdr

### Configure Herdr

Install host `hc` and `herdr-app`. Use the same Core session for the app
and the launcher. Register the integration on the host.

```sh
mise x -- agent-sandbox register herdr
```

### Command palettes

1. Open **Launch Agent Sandbox…** and choose a program.
2. Choose **Without a checkout**, **Use current checkout** or **Choose checkout folder…**.
   Use **Load projects…** to browse or change the search folder.
3. Leave **Use existing host login** off to sign in inside the sandbox.
   Launch the sandbox and open its space. Even from a remote space, the
   sandbox runs on the local host.
4. Use **Manage sandboxes…** to start or stop a sandbox.

![Herdr launch form](images/herdr-sandbox-launch.png)

For host supervision, run `agent-sandbox run --name worker --herdr --detach`
from the supervising hc terminal. Set `--hc-session NAME` to pick a core.
Use `shell --herdr-space ID` with an optional `--herdr-tab ID` to target
a space. [Send tasks and read reports with hc](herdr.md#connect-a-sandbox).

## Create and use a sandbox

### Open a shell or agent

Run one of these commands on the host. The CLI shares no files or logins
unless you ask. Use `--agent codex`, `claude`, `opencode` or `agy` for an agent.

```sh
agent-sandbox run --name work
agent-sandbox run --name feature --agent codex --mount-git
```

Start names with a lowercase letter or digit. Use up to 50 lowercase
letters, digits, underscores or hyphens. Herdr limits names to 32 characters.

### Add or reconnect to a terminal

```sh
agent-sandbox shell --name feature --terminal review --detach
agent-sandbox terminals --name feature
agent-sandbox attach --name feature --terminal review
```

Press Ctrl+Backslash to detach from hc. Use the Rex app to reconnect to
a Rex pane. Closing a terminal leaves the guest running.

### Run a custom command

```sh
agent-sandbox shell --name feature --exec git status --short
agent-sandbox shell --name feature --exec sh -lc 'node --version && pnpm --version'
```

Put all options before `--exec`. Each following argument goes to the
program as written. Outside Rex, the CLI uses the local runtime and keeps
stdin, stdout and the exit code. Use `--detach` or `--herdr-space` for hc.

## Configuration

Choose mounts and resources at creation. A restart keeps them.
In Rex, press Enter to edit a row. Clear a custom value to restore its
default. Choose **Add entry…** for each port, mount or command argument.
To remove an entry, select it and clear the field. Removing the executable
clears the custom command.

| Rex setting         | CLI option                  | Default or effect                                                        |
| ------------------- | --------------------------- | ------------------------------------------------------------------------ |
| Checkout            | `--mount-git [PATH]`        | Rex uses the current checkout if found. CLI starts in guest `/workspace` |
| Sandbox name        | `--name NAME`               | Rex suggests a name. CLI requires one                                    |
| Host login in agent | `--use-host-login`          | On for Rex agents. Off for CLI and Herdr                                 |
| Host login file     | `--login-file PATH`         | Claude setup token or OpenCode export                                    |
| Initial prompt      | `--prompt TEXT`             | Empty. Requires an agent and excludes a custom command                   |
| Nested containers   | `--no-nested-containers`    | Off in Rex. On for CLI and Herdr                                         |
| Git commit identity | `--git-name`, `--git-email` | Read from a shared checkout when available                               |

### Resources and startup

| Rex setting    | CLI option              | Default or effect                                                                |
| -------------- | ----------------------- | -------------------------------------------------------------------------------- |
| CPUs           | `--cpus N`              | 4                                                                                |
| Memory         | `--memory SIZE`         | 4G                                                                               |
| DNS            | `--dns IP`              | Podman uses the host resolver. Apple Container uses `CONTAINER_DNS` or `1.1.1.1` |
| Image          | `--image TAG`           | Base for Shell or the selected agent's image                                     |
| Terminal name  | `--terminal NAME`       | Rex uses `shell` or the agent ID                                                 |
| Custom command | `--exec COMMAND ARG...` | Replaces the program. Enter one argument per row                                 |
| Delete on stop | `--rm`                  | Off. Turn on only for disposable guests                                          |

### Sharing and ports

| Rex setting      | CLI option                      | Default or effect                                              |
| ---------------- | ------------------------------- | -------------------------------------------------------------- |
| Host home        | `--home PATH`                   | Host home supplies login and skill paths and sets guest `HOME` |
| Share skills     | `--mount-skills`                | Off. Shares the host skills folder read-only                   |
| Codex auth file  | `--mount-codex-auth`            | Read-only. For Codex, use **Host login in agent**              |
| Directory mounts | `--volume SOURCE:TARGET:ro\|rw` | None. Use an existing host folder and absolute guest path      |
| TCP ports        | `--publish HOST:GUEST`          | None. Forward TCP to host loopback only                        |

```sh
agent-sandbox run --name web --cpus 6 --memory 8G --publish 8080:3000 \
  --volume "$HOME/Documents/reference:/reference:ro"
```

Bind the guest service to `0.0.0.0:3000` and open `http://127.0.0.1:8080`
on the host. [Review sharing rules](sharing.md) before you grant access.
Managed Codex and Antigravity skip guest permission prompts. Guests have
network access. The sandbox does not enforce approval before a Git push.

### Git commit identity

Open **Git commit identity** and highlight **Name** or **Email** to see
the author and committer. Git reads the checkout's config, conditional
includes and identity variables. Each override sets that field for both roles.

```sh
agent-sandbox run --name review --mount-git --git-name 'Example User' --git-email user@example.invalid
```

Without a checkout, set both fields yourself. In the guest, check
`git var GIT_AUTHOR_IDENT` and `git var GIT_COMMITTER_IDENT`. This sets guest
variables. It leaves host config, signing keys and GitHub access alone.

### Nested containers

Turn on **Nested containers** in Rex or use the CLI default. Run
`podman build`, `podman run` or `podman-compose up -d` inside the guest.
To reach an inner service on port 80, publish `8080:80` inside and
`8080:8080` on the outer sandbox. Use guest ports above 1023.

Nested Podman uses guest UID 1000, TUN and the sandbox's CPU and memory
limits. Apple Container relaxes VM path restrictions. Linux shares the
host kernel, unmasks `/proc/*` and uses VFS storage. Images with IDs above
64536 can fail to unpack. Use `--no-nested-containers` to skip this setup.

### Google Antigravity

Choose **Antigravity** or run `agent-sandbox run --name design --agent agy`.
Host login creates a private guest copy. The CLI flag is `--copy-agy-auth`.
See [Antigravity login](sharing.md#antigravity-login).

## Stop, restart, and delete

```sh
agent-sandbox status
agent-sandbox stop --name feature
agent-sandbox start --name feature --agent codex
```

Stopping ends processes. Starting opens a new one with the saved guest
files. Pick a program already in the image. Edits to shared files stay on the host.

**Save guest work before you delete a sandbox or stop a guest with `--rm`.**
For example, in a running CLI sandbox, copy a report to the host and
check the file before deletion.

```sh
agent-sandbox shell --name feature --exec cat /tmp/report.txt > feature-report.txt
```

Use `agent-sandbox delete --name feature` to remove the guest and its session.
For Rex guests, copy work to a writable share first. See the
[handoff checklist](herdr.md#worker-handoff).

## Images

Use `base` for Bash or pick `codex`, `claude`, `opencode` or `agy`.
The first launch builds a missing default image. Each profile has its own
version. Existing guests keep their original images.

```sh
agent-sandbox build --profile codex --json
agent-sandbox scan --profile codex --json
```

Use `--engine container|podman|docker` for builds and scans. Use `--image TAG`
to pick a custom image at launch. The amd64 OpenCode image requires AVX2.
See [included tools and project dependencies](base-image.md).

## Structured output

Use `--json` before `--exec`. Read `ok`, `exit_code`, `data` and, on failure,
`error.message`. Logs and workload output go to stderr. Use `--detach` for
managed launches except `run --rex`. Interactive `attach` cannot use JSON.

```sh
agent-sandbox run --name worker --agent codex --detach --json
agent-sandbox terminals --name worker --json
agent-sandbox status --json
```

Use `data.terminal` for the ID and `data.address` for the hc address or Rex
block ID. Rex also returns `rex_session` and `rex_server`. A foreground command
keeps its exit code. A blocked scan returns 42 and keeps `data.report`.
See [scan coverage](verification.md#reports-and-scan-coverage).

## Troubleshooting

| Symptom                    | What to check                                                                                                      |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| Rex action missing         | Compare `agent-sandbox plugin-info --json` with `amber list` or repeat standalone registration                     |
| No checkout in Rex         | Open the block from a Git terminal or enter a path on the Rex host                                                 |
| Host login fails           | Review [login requirements](sharing.md#authentication-limitations). A guest cannot refresh a read-only Codex login |
| Linux mount fails          | Check the host user's permissions, primary group and SELinux labels                                                |
| New settings do not appear | Close the old block and reopen it after registration                                                               |

## Other install methods

For a branch build, use the [source steps](#build-from-source-for-development).
Keep the extracted files together for both setup methods.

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

Clone the repo. Read its Mise config, then build the same archive as CI.

```sh
mise trust
mise install
mise run setup
mise run package
```

Find the archive and `SHA256SUMS` in `.artifacts/release/`. Follow the install
steps for your host. Use `mise run test:package` to check the archive.

### Codex discovery

The release includes a skill. Make it available to Codex under your user
skills folder, then start a new Codex session and invoke `$agent-sandbox` to
check discovery. Run the following once after the launcher is on `PATH`.

```sh
mkdir -p "$HOME/.agents/skills/agent-sandbox"
(set -C; agent-sandbox --skill > "$HOME/.agents/skills/agent-sandbox/SKILL.md")
```

If the file exists, compare it with `agent-sandbox --skill` before updating it.
See [how Codex discovers skills](https://developers.openai.com/codex/skills).
