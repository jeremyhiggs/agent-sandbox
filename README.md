# Agent Sandbox

Run Codex, Claude Code, OpenCode, Antigravity or Bash in a persistent sandbox.
The CLI uses rootless Podman on Linux and Apple Container on Apple silicon.
Your tools and files survive a restart. You choose which host files and
logins to share when you create the sandbox.

See the [changelog](CHANGELOG.md).

## Install

Install Git and [Mise](https://mise.jdx.dev) 2026.11.12 or later.
On Linux x86_64, [set up rootless Podman](docs/usage.md#linux-x86_64) first.
Both native releases include Node.js.

```sh
mise use -g github:jeremyhiggs/agent-sandbox@0.5.0
mise x -- agent-sandbox --version
```

Activate Mise in your shell or add its shims to `PATH`.

Register the integration for the app you use.

```sh
mise x -- agent-sandbox register rex
mise x -- agent-sandbox register herdr
```

To switch versions, run `mise use -g` with the version you want.
Register each app again.

You can also [install or build by hand](docs/usage.md#installation).

## Run a sandbox

Start Codex and sign in inside the sandbox. By default, the CLI shares
no host files or credentials.

```sh
agent-sandbox run --name work --agent codex
```

Add `--mount-git` to give Codex write access to your current checkout
and its Git metadata.

```sh
agent-sandbox run --name feature --agent codex --mount-git
```

Use `--agent claude`, `--agent opencode` or `--agent agy` for other agents.
Omit `--agent` to open Bash. If the image is missing, the first launch builds it.
Each sandbox defaults to 4 CPUs and 4 GB RAM. Choose resources and mounts at creation.

The Agent Sandbox custom block UI requires Rex Server 1.1 (preview 4 or later).
Choose **Agent Sandbox…** or run `agent-sandbox ui`
from a host terminal to launch, start, stop or inspect a sandbox.
New sandboxes use guest-only login and leave nested containers off.
[Rex block setup](docs/usage.md#rex-supervision) · [Amber setup](docs/usage.md#amber-registration) · [Browser and native capture tasks](docs/verification.md#capture-the-rex-block) · [Rex capture skill](skills/rex-block-capture/SKILL.md)

In Herdr, open **Launch Agent Sandbox…**. From the CLI, select the integration
with `--rex` or `--herdr`. [Herdr palette guide](docs/usage.md#command-palettes)

## Choose what to share

| Option                          | Host access                                   |
| ------------------------------- | --------------------------------------------- |
| `--mount-git [PATH]`            | Read/write Git checkout and required metadata |
| `--mount-codex-auth`            | Read-only Codex `auth.json`                   |
| `--use-host-login`              | Existing login for the selected agent         |
| `--mount-skills`                | Read-only shared skills                       |
| `--volume SOURCE:TARGET:ro\|rw` | Selected directory with explicit access mode  |

- Inspect the mounts before startup. Writable shares expose files, Git history and refs to agent changes.
- Managed Codex and Antigravity run without guest permission prompts. Host permission checks remain enabled.
- The guest has network access but no enforced push-approval gate. It does not receive host GitHub credentials or SSH keys automatically.
- Codex login reuse requires a file-backed login. The guest cannot save refreshed credentials. Apple Container shares the file's parent directory with the VM internally.

Read the [guide to mounts and logins](docs/sharing.md) before you share more files or reuse a login.

## Manage a sandbox

```sh
agent-sandbox status
agent-sandbox shell --name feature
agent-sandbox terminals --name feature
agent-sandbox stop --name feature
agent-sandbox start --name feature --agent codex
agent-sandbox delete --name feature
```

Closing a terminal leaves the sandbox running. `stop` keeps guest files
and `start` opens a new process. `delete` removes guest files and session state.

**With `--rm`, stopping the sandbox deletes it.** Export your work first.

## Guides

- [Usage](docs/usage.md): options, terminals, palettes, images and JSON output
- [Mount rules and login recovery](docs/sharing.md)
- [Herdr supervision](docs/herdr.md) and [Rex supervision](docs/usage.md#rex-supervision)
- [Tools in the base image and how to add more](docs/base-image.md)
- [Tests and releases](docs/verification.md) and [locks](docs/reproducibility.md)

Run `agent-sandbox --help` for options. Install the [Codex skill](docs/usage.md#codex-discovery)
so Codex can discover the sandbox workflow in a new session.
If you work on this repo, follow [AGENTS.md](AGENTS.md).
