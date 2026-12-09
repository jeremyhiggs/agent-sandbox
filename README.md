# Agent Sandbox

Run Codex, Claude Code, OpenCode, Antigravity or Bash in a persistent Linux
sandbox on an Apple silicon Mac. Each sandbox keeps its tools and files until
you delete it. Host files and credentials are not shared by default.

Version **0.4.0** · [Changelog](CHANGELOG.md)

## Install

You need an Apple silicon Mac, Git and [Mise](https://mise.jdx.dev) 2026.11.12
or later. Agent Sandbox uses Apple's `container` runtime.

```sh
mise use -g github:jeremyhiggs/agent-sandbox@0.4.0
mise x -- agent-sandbox --version
```

Activate Mise in your shell or add its shims to `PATH`.

Optional: register the command palettes in Rex or Herdr.

```sh
mise x -- agent-sandbox register rex
mise x -- agent-sandbox register herdr
```

To upgrade or downgrade, select the desired version with `mise use -g`.
Repeat registration for the applications you use.

See [manual installation and source builds](docs/usage.md#installation) for alternatives.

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
Omit `--agent` to open Bash. The first launch of an image can take a few minutes.
Each sandbox defaults to 4 CPUs and 4 GB RAM. Choose resources and mounts at creation.

In Rex or Herdr, search for **Launch Agent Sandbox…**. Choose an agent and
whether to share a checkout. Use **Start Agent Sandbox…** and **Stop Agent Sandbox…**
to manage existing sandboxes. See the [palette guide](docs/usage.md#command-palettes).
For CLI launches, choose either `--rex` or `--herdr`.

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

Read [file sharing and authentication](docs/sharing.md) before sharing credentials
or mounting additional files.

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
- [File sharing and authentication](docs/sharing.md): mount rules and login recovery
- [Herdr supervision](docs/herdr.md) and [Rex supervision](docs/usage.md#rex-supervision)
- [Base image](docs/base-image.md): preinstalled tools and dependency setup
- [Verification](docs/verification.md) and [reproducibility](docs/reproducibility.md): development and releases

Run `agent-sandbox --help` for command options and `agent-sandbox --skill` for
agent guidance. Developers must follow [AGENTS.md](AGENTS.md).
