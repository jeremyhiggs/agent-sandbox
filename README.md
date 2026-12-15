# Agent Sandbox

Run Codex, Claude Code, OpenCode, Antigravity or Bash in a persistent sandbox.
Use rootless Podman on Linux or Apple Container on an Apple silicon Mac.
Each sandbox keeps its tools and files until you delete it.
CLI launches share no host files or credentials by default.

See the [0.4.0 changelog](CHANGELOG.md#040---2026-12-09).

## Install

Install Git and [Mise](https://mise.jdx.dev) 2026.11.12 or later.
On Linux x86_64, [set up rootless Podman](docs/usage.md#linux-x86_64).
Apple silicon Macs use Apple Container. Both native releases include Node.js.

```sh
mise use -g github:jeremyhiggs/agent-sandbox@0.4.0
mise x -- agent-sandbox --version
```

Activate Mise in your shell or add its shims to `PATH`.

On macOS, register the palette if you use Rex or Herdr.

```sh
mise x -- agent-sandbox register rex
mise x -- agent-sandbox register herdr
```

To upgrade or downgrade, select the desired version with `mise use -g`.
Register each app again.

You can also [install or build by hand](docs/usage.md#installation).

## Run a sandbox

Start an agent without sharing host files or credentials. Sign in inside the
sandbox:

```sh
agent-sandbox run --name work --agent codex
```

To share your current Git checkout, add `--mount-git`:

```sh
agent-sandbox run --name feature --agent codex --mount-git
```

Use `--agent claude`, `--agent opencode` or `--agent agy` for other agents.
Omit `--agent` to open Bash. If the image is missing, the first launch builds it.
Each sandbox defaults to 4 CPUs and 4 GB RAM. Choose resources and mounts at creation.

In Rex or Herdr, search for **Launch Agent Sandbox…**. Choose an agent and
whether to share a checkout. Rex uses your host login for agents by default;
select **Disable host login in agent** to sign in inside the sandbox. Use
**Start Agent Sandbox…** and **Stop Agent Sandbox…**
to manage existing sandboxes. See the [palette guide](docs/usage.md#command-palettes).
For CLI launches, choose either `--rex` or `--herdr`.

Watch a Rex launch: [Shell](docs/images/rex-sandbox-demo.mp4) or [Codex](docs/images/rex-sandbox-codex.mp4).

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

Exiting a terminal leaves the sandbox running. Stopping it keeps guest files;
starting it opens a new process. Deleting it removes guest-local files and session
state. With `--rm`, stopping also deletes the sandbox. Export guest-local work
first.

## Guides

- [Usage](docs/usage.md): options, terminals, palettes, images and JSON output
- [Mount rules and login recovery](docs/sharing.md)
- [Herdr supervision](docs/herdr.md) and [Rex supervision](docs/usage.md#rex-supervision)
- [Tools in the base image and how to add more](docs/base-image.md)
- [Tests and releases](docs/verification.md) and [locks](docs/reproducibility.md)

Run `agent-sandbox --help` for options. Use `agent-sandbox --skill` for agents.
If you work on this repo, follow [AGENTS.md](AGENTS.md).
