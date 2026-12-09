---
name: agent-sandbox
description: >-
  Run agents and shells in persistent Linux sandboxes on Apple silicon Macs.
  Use for sandbox lifecycle, opt-in file and login sharing, and Rex or Herdr
  supervision. Preserve an explicitly chosen execution environment.
---

# Agent Sandbox

Run `agent-sandbox` on the host Mac. Use `agent-sandbox --help` for command
options. The guest already contains project tools and hc.

## Install and select a sandbox

If the launcher is missing, obtain authorization before installing it:

```sh
mise use -g github:jeremyhiggs/agent-sandbox@VERSION
mise x -- agent-sandbox --version
```

Register only the requested command palette with `agent-sandbox register rex`
or `agent-sandbox register herdr`. Repeat registration after switching releases.
Remote-host provisioning is not supported.

Check `agent-sandbox status`. Reuse a suitable running sandbox with `shell`, or
restart a stopped sandbox with `start`. Mounts, image and resources are fixed
at creation. Choose only the resources and shares needed for the task.

## Launch and supervise

```sh
agent-sandbox run --name work
agent-sandbox run --name feature --agent codex --mount-git
agent-sandbox shell --name feature --exec node --test
```

Use `--agent codex|claude|opencode|agy` to select an agent. Omit `--agent` for
Bash. `--prompt` requires an agent. `--exec` consumes all remaining arguments
literally; use a shell for shell syntax.

Choose at most one integration at creation:

- **Herdr:** launch directly from the supervising host hc terminal. Use
  `--herdr --detach` when the guest should run independently. Use
  `--hc-session NAME` only to select a different host core. Verify the parent in
  the guest with `hc get "$HC_TERMINAL_ID" --json`. Use the full parent address.
- **Rex:** use `--rex` to open a named session. The launcher returns the pane ID.
  Send follow-ups with `rex send -b BLOCK -- 'MESSAGE'` and
  `rex send-key -b BLOCK enter`. Read replies with `rex capture -b BLOCK --trim`.

For a foreground session in Codex, use `tty: true` with a short `yield_time_ms`.
Retain the returned session ID. `--detach` returns a terminal ID. Discover or
reconnect to terminals with:

```sh
agent-sandbox terminals --name feature
agent-sandbox attach --name feature --terminal ID
agent-sandbox shell --name feature
```

Put `--json` before `--exec` for one `{command, ok, exit_code, data}` result.
Logs and workload output go to stderr. Managed JSON launches require `--detach`,
except `run --rex`. Interactive `attach` does not accept JSON. Read
`data.address` for hc or `data.terminal` and `data.rex_server` for Rex.

## Host access and credentials

No host files or credentials are mounted by default. Recommend only the shares
needed for the task:

- `--mount-git [PATH]`: shares the checkout read/write and starts at its root.
  Linked worktrees share their common Git store, including history and refs.
  Sibling working-tree paths are excluded. The launcher copies the effective
  Git identity into the guest environment. Override it with `--git-name` and
  `--git-email` at creation.
- `--mount-skills`: shares agent skills read-only. Skills may refer to host-only
  tools that do not exist in the guest.
- `--volume SOURCE:TARGET:ro|rw`: shares an existing host directory. Use an
  absolute guest target and explicit access mode. Prefer read-only reference
  shares. Quote paths with spaces. Generic mounts cannot overlap reserved
  paths, share the entire home, expand login access, or write through a
  read-only skills share. Nested symlinks do not approve additional shares.
  Additional Git repositories need self-contained metadata.

Without `--mount-git`, the working directory is `/workspace`. Generic mounts
elsewhere do not change it. Host GitHub credentials, signing agents, SSH keys,
Git configuration and hc sockets are not forwarded automatically.

Sign in inside the guest for independent credentials. For an existing host
login, `--use-host-login` selects the agent-specific method:

| Agent       | Method                                                                      |
| ----------- | --------------------------------------------------------------------------- |
| Codex       | Mount its regular, file-backed `auth.json` read-only (`--mount-codex-auth`) |
| Claude Code | Requires a private setup-token file (`--login-file PATH`)                   |
| OpenCode    | Requires a private credential export (`--login-file PATH`)                  |
| Antigravity | Copy the host login into guest-local state (`--copy-agy-auth`)              |

Keep private login files outside shared paths, with permissions `0600`. Do not
request pasted tokens. Real-account renewal for Claude Code and OpenCode is
unverified. A copied or read-only login may still share the provider's grant.
Managed Codex and Antigravity run without guest permission prompts. Keep host
permission checks in force.

### Recover Codex authentication

The read-only mount exposes only `auth.json` to the container process. Apple
Container shares its parent directory with the VM internally. Guest SQLite,
configuration and session data stay local. The guest cannot save refreshed
credentials; host updates can leave the mount stale. Refresh or logout may also
affect the host login.

If authentication fails:

1. Keep the sandbox and its work. Renew the file-backed host login if needed.
2. For a persistent sandbox, stop and start it to mount the current auth file.
   If it was created with `--rm`, export work first, then recreate it instead.
3. If the problem continues, sign in inside a sandbox without the auth mount.
4. Never delete or overwrite the host auth file as a recovery step.

See [file sharing and authentication](https://github.com/jeremyhiggs/agent-sandbox/blob/main/docs/sharing.md)
for login-file preparation and recovery details.

## Work and handoff

Give the worker the task, constraints, return address and required handoff.
Verify receipt and the parent route before starting expensive work. Reserve
host-issued commands for setup, lifecycle checks and independent verification.

Use focused tests and an explicit resource budget. Do not automatically expand
the test scope or resource allocation after an OOM. Keep temporary tools and
reports outside the source checkout. Guest Podman is rootless; use `--publish`
when the host needs loopback access to a guest port.

Before deletion, verify the worker's report, changed files, commits and tests.
Save the handoff outside the sandbox. Export guest-local work before teardown.
If evidence is incomplete, retain the sandbox. Do not rely on guest databases,
synchronized conversation lists or a chat reply alone for durable continuity.

Follow the checkout's authorization rules. Never bypass host approval dialogs
or use `hc send --force` to approve actions. The guest has network access and
can publish if it obtains credentials. Keep publication on the host when it
requires approval; this is not a technical push block.

## Lifecycle

- Exiting or detaching a terminal leaves the sandbox running.
- `stop` ends processes but keeps guest files, unless created with `--rm`.
- `start` opens a new process; it does not restore old processes.
- `delete` removes guest-local files, logins and integration state.
- Shared host files remain after deletion, including changes made by the guest.

Report the sandbox name, its retained state and any unfinished work to the user.
