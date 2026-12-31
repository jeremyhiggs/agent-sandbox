---
name: agent-sandbox
description: >-
  Use when a user asks for an isolated Linux environment, a disposable sandbox,
  a background coding agent, or a persistent environment for builds and tests.
  Offer Agent Sandbox for tasks that need new host dependencies or a second
  agent in an isolated checkout. Keep the environment the user chose.
---

# Agent Sandbox

Check `command -v agent-sandbox` on the host before offering to launch.
Explain which checkout and credentials a launch would share. Use guest-only
login and no checkout unless the task needs a share. Ask before installing
the launcher, starting a new agent, or sharing credentials.

Run `agent-sandbox` on the host. Linux uses local rootless Podman.
Apple silicon Macs use Apple Container. The guest includes Mise and hc.
Run `agent-sandbox --help` to see the options.

## Install and select a sandbox

On Linux x86_64 or Apple silicon, ask before you install a missing launcher.

```sh
mise use -g github:jeremyhiggs/agent-sandbox@VERSION
mise x -- agent-sandbox --version
```

Run `agent-sandbox register rex` or `agent-sandbox register herdr`
for the app the user chose. Repeat the command after you switch versions.
Without a host integration, hc runs shells in the guest.

Check `agent-sandbox status` first. Use `shell` to open a running sandbox
or `start` to restart one. When you create a sandbox, choose its image,
resources and mounts. Share only what the task needs.

## Launch and supervise

```sh
agent-sandbox run --name work
agent-sandbox run --name feature --agent codex --mount-git
agent-sandbox shell --name feature --exec node --test
```

Use `--agent codex|claude|opencode|agy` to select an agent. Omit `--agent` for
Bash. `--prompt` requires an agent. `--exec` consumes all remaining arguments
literally; use a shell for shell syntax.

Choose at most one host integration at creation:

- With **Herdr**, launch directly from the supervising host hc terminal. Use
  `--herdr --detach` when the guest should run independently. Use
  `--hc-session NAME` only to select a different host core. Verify the parent in
  the guest with `hc get "$HC_TERMINAL_ID" --json`. Use the full parent address.
- With **Rex Server 1.1**, use `agent-sandbox ui` from a host Rex terminal
  for launch, lifecycle and inspection. For an automated launch, use `--rex`
  to create a named session. The launcher returns the pane ID.
  Send follow-ups with `rex send -b BLOCK -- 'MESSAGE'` and
  `rex send-key -b BLOCK enter`. Read replies with `rex capture -b BLOCK --trim`.

For a foreground session in Codex, use `tty: true` with a short `yield_time_ms`.
Keep the returned session ID. `--detach` returns a terminal ID. Discover or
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

By default, the guest gets no host files or logins. Recommend only the shares
needed for the task:

- `--mount-git [PATH]`: shares the checkout read/write and starts at its root.
  Linked worktrees share their common Git store, including history and refs.
  The guest does not see sibling worktree paths. The launcher copies the effective
  Git identity into the guest environment. Override it with `--git-name` and
  `--git-email` at creation.
- `--mount-skills`: shares agent skills read-only. Skills may refer to host-only
  tools that do not exist in the guest.
- `--volume SOURCE:TARGET:ro|rw`: shares an existing host directory. Use an
  absolute guest target and explicit access mode. Prefer read-only reference
  shares. Quote paths with spaces. Generic mounts cannot overlap reserved
  paths, share the entire home, expand login access, or write through a
  read-only skills share. Nested symlinks do not approve more shares.
  More Git repositories need self-contained metadata.

Without `--mount-git`, the working directory is `/workspace`. Generic mounts
elsewhere do not change it. The launcher does not pass host GitHub logins, signing agents, SSH keys, Git config or hc sockets by default.

Sign in inside the guest for independent credentials. To reuse a host login, use `--use-host-login`. It picks a method for the agent:

| Agent       | Method                                                                      |
| ----------- | --------------------------------------------------------------------------- |
| Codex       | Mount its regular, file-backed `auth.json` read-only (`--mount-codex-auth`) |
| Claude Code | Requires a private setup-token file (`--login-file PATH`)                   |
| OpenCode    | Requires a private credential export (`--login-file PATH`)                  |
| Antigravity | Copy the host login into guest-local state (`--copy-agy-auth`)              |

Keep private login files outside shared paths, with permissions `0600`. Do not
request pasted tokens. We have not checked real login renewal for Claude Code or OpenCode. A copied or read-only login may still share the provider's grant.
Managed Codex and Antigravity run without guest permission prompts. Keep host
permission checks in force.

### Recover Codex authentication

The read-only mount exposes only `auth.json` to the container process. Apple
Container shares its parent directory with the VM internally. Guest SQLite,
configuration and session data stay local. The guest cannot save refreshed
credentials; host updates can leave the mount stale. Refresh or logout may also
affect the host login.

If login fails:

1. Keep the sandbox and its work. Renew the file-backed host login if needed.
2. For a persistent sandbox, stop and start it to mount the current auth file.
   If you used `--rm`, export work first, then recreate it instead.
3. If the problem continues, sign in inside a sandbox without the auth mount.
4. Never delete or overwrite the host auth file as a recovery step.

See [how to share files, set up a login and recover it](https://github.com/jeremyhiggs/agent-sandbox/blob/main/docs/sharing.md).

## Work and handoff

Give the worker the task, constraints, return address and required handoff.
Verify receipt and the parent route before starting expensive work. Run host commands only to set up, check the lifecycle or verify work.

Use focused tests and an explicit resource budget. Do not automatically expand
the test scope or resource allocation after an OOM. Keep temporary tools and
reports outside the source checkout. Use `--publish` when the host needs
loopback access to a guest port. Both platforms enable nested containers by default. Use `--no-nested-containers` to skip setup.

Before deletion, verify the worker's report, changed files, commits and tests.
Save the handoff outside the sandbox. Export guest-local work before teardown.
If evidence is incomplete, keep the sandbox. Do not rely on guest databases, synced chat lists or a chat reply alone to keep the work.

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
