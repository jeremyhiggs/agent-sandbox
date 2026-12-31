# File sharing and authentication

The CLI shares no host files or logins by default. Choose what to share
when you create a sandbox. The Rex block shares the current Git checkout for read and write access by default. Agent programs also use your host login by default.

## Available mounts

| Option                                  | Host content and access                                                          |
| --------------------------------------- | -------------------------------------------------------------------------------- |
| `--mount-git [PATH]`                    | Read/write checkout or worktree and its required Git metadata, at the same paths |
| `--mount-codex-auth`                    | Read-only `~/.codex/auth.json`, at the same path                                 |
| `--mount-skills`                        | Read-only `~/.agents/skills` and approved direct symlink targets                 |
| `--volume SOURCE:TARGET:ro\|rw` or `-v` | An existing directory at a chosen guest path; repeat for each directory          |

Choose mounts separately from the agent. Use `--home PATH` to choose where
the CLI looks for host state and skills. The guest gets only the files
you share. This example gives Codex a writable checkout, a read-only login
and two folders with different access modes.

```sh
agent-sandbox run --name feature --agent codex --mount-git --mount-codex-auth \
  --volume "$HOME/Documents/reference:/reference:ro" \
  --volume "$HOME/Documents/sandbox-output:/output:rw"
```

Check the source, target and mode the launcher prints for each mount.
`shell` and `start` reuse the mounts you chose at creation.

On Linux, Podman maps the guest user to your host UID and primary GID.
The guest does not inherit your other groups. Check that your user or
primary group can read each source and write to each writable share.

Podman keeps host file modes and SELinux labels. On hosts that enforce
SELinux, label each source for the access the guest needs before launch.
See the [Linux mount requirements](usage.md#linux-x86_64).

### Directory rules

- Use existing source directories. Relative paths start at the caller's working
  directory. Source symlinks resolve to their canonical host directory.
- Use absolute guest paths. Specify `ro` or `rw` explicitly and
  quote paths containing spaces. This supports directory bind mounts, not named
  volumes, automatic directory creation or generic file mounts.
- Do not overlap other mounts, the selected checkout or reserved runtime paths.
  You cannot mount the entire host or guest home.
- With `--mount-codex-auth`, generic shares cannot expose other state from the
  selected host Codex directory or cover its guest directory.
- The launcher rejects writable aliases of shared skills. Nested symlinks do not approve
  more host shares.

### Git access and publishing

`--mount-git` selects the checkout root and starting directory. Registered linked
worktrees also share their validated common Git store so status, staging and
commits work. That store includes shared refs and history: the agent can change
or delete them. The guest does not see sibling worktree paths. It can still read files from commits on other branches.

Use normal checkouts and registered linked worktrees. The launcher rejects symlinked `.git` paths, separate Git directories and submodule gitfiles. With `--volume`, share a repo that has its own Git data. The launcher will not look outside that mount for Git data. `.jj` links do not add stores.

The guest does not get host SSH or AWS folders, credential helpers, signing agents, global Git config, runtime sockets or hc state by default. See [how to set a Git name and email](usage.md#git-commit-identity). The image has `gh` but no host GitHub login. Builds do not include user config, logins or checkout files.

The guest has network access and can publish if it obtains credentials.
Credential exclusion is not an enforced push-approval gate. Keep publication on
the host when it needs manual approval, and do not provision publishing
credentials in the guest.

## Authentication limitations

Rex agent launches use the host login by default. Turn off **Host login in agent** to sign in inside the sandbox. Herdr offers **Use existing host
login** (off by default). CLI launches require `--use-host-login` with
`run --agent NAME`. Provider environment variables are not shared by default.

| Agent       | Host login reuse                                                   | Why this method                                                              | Guest credential updates          |
| ----------- | ------------------------------------------------------------------ | ---------------------------------------------------------------------------- | --------------------------------- |
| Codex       | [Read-only auth-file mount](#codex-read-only-authentication)       | Uses one file; no other Codex state                                          | Cannot save refreshed credentials |
| Antigravity | [Private guest-local copy](#antigravity-login)                     | Host login may be in Keychain; the guest needs writable state                | Guest-local writes allowed        |
| Claude Code | [Private setup-token file](#claude-code-and-opencode-login-files)  | Uses the supported dedicated token instead of exporting Keychain credentials | No automatic token renewal        |
| OpenCode    | [Private credential export](#claude-code-and-opencode-login-files) | OpenCode v2 uses a writable database containing other state                  | Guest-local writes allowed        |

Read-only mounts block writes to the host file. The guest can still read and use the login. Copying or importing avoids mounting the host
credential store but does not guarantee a separate authorization grant. A
provider may rotate or revoke credentials, affecting both environments.
For independent credentials, sign in inside the sandbox instead of reusing the
host login. Guest logins survive stop and start. Deleting the guest clears them.

Offline tests use fake logins for Claude Code and OpenCode. They do not check real access or login renewal. You cannot reuse a login through a generic mount.

## Claude Code and OpenCode login files

These two agents require a file you prepare explicitly. Store it outside any
shared checkout or directory with permissions `0600`; the launcher rejects
files inside shared locations and symlinks at the file itself. The palettes ask
for its absolute path; they never ask you to paste a token. The CLI accepts the path with
`--use-host-login --login-file PATH`.

- For Claude Code, use the provider's `claude setup-token` command and save the
  resulting token, without other text, in a private file. The launcher uses
  Claude Code's `CLAUDE_CODE_OAUTH_TOKEN` setting in the guest only. This is not
  a copy of a Keychain login and does not renew the setup token automatically.
- For OpenCode, use the provider's `opencode auth export` command for the account
  you want to reuse. The launcher imports the export with `opencode auth import`
  inside the guest, without copying the host database or session history. The
  database needs writable state for credential updates; mounting it read-only
  would also expose unrelated data.

The launcher mounts neither file. Use this option only for an account you want the guest to use.
Host credential files remain unchanged. Guest and host may still share a provider
authorization grant. See the [OpenCode auth commands](https://opencode.ai/docs/cli/commands/#auth)
and [Claude Code authentication documentation](https://code.claude.com/docs/en/legal-and-compliance#authentication-and-credential-use).

## Antigravity login

To reuse your host Antigravity login, enable host login in either palette
or pass `--use-host-login` (or `--copy-agy-auth`) when creating an
`agy` sandbox.

```sh
agent-sandbox run --name antigravity --agent agy --copy-agy-auth
```

The launcher copies a file-backed Antigravity OAuth login from the selected host
home. With the normal host home and no token file, it reads the Antigravity
login item from macOS Keychain. macOS may prompt for access. The guest stores
the login in a private file that Antigravity can update. Guest login changes
stay in the guest. Stopping a persistent sandbox keeps its copy, and deleting
the sandbox removes it. Leave the copy option off to sign in inside the guest
instead.

## Codex read-only authentication

`--mount-codex-auth` reuses an existing file-backed host login without another
guest sign-in. Both `.codex` and `auth.json` must be real paths, not symlinks;
`auth.json` must be a regular file. Keychain-only credentials are not transferred.
To create file-backed credentials, run on the host:

```sh
codex -c 'cli_auth_credentials_store="file"' login
```

Only `auth.json` reaches the ordinary container process through the read-only
file mount. The helper does not share host config, hooks, transcripts, sessions or databases. Other mounts give their own access. The guest's remaining
`.codex` state is writable and local.

### Mount and refresh limits

Apple Container 1.7.1 shares the file's parent directory with its VM internally,
then bind-mounts the selected file into the workload. This is not an auth-only
export at the VM boundary. See Apple's [single-file mount trade-offs](https://github.com/apple/containerization/blob/0.54.0/docs/single-file-mounts.md#trade-offs).

The guest cannot save refreshed credentials or replace the mount. Codex uses a
temporary sibling file and atomic rename, which a writable single-file mount
would also reject. Host-side atomic replacement can leave a running mount stale
or unreadable; do not assume a login update reaches a running guest.

Read-only protects the host file, not the provider login grant. Guest refresh or
logout can affect that grant before the local write fails, so the host may also
need a fresh login. An initial successful request does not prove refresh works.

### Recover a login

If login or refresh fails, use these steps. This includes read-only file errors, `EBUSY` and a missing `auth.json`.

1. Keep the sandbox and its work. Renew the host login with the file-backed
   command above if needed.
2. Check if you used `--rm` before you stop the sandbox.

   For an `--rm` guest, first export local work and save a
   [verified handoff](herdr.md#worker-handoff). Stopping deletes it; recreate the
   sandbox with the renewed auth file instead of using `start`.

   For a persistent guest created without `--rm`, stop and start it to remount
   the current file:

   ```sh
   agent-sandbox stop --name codex-work
   agent-sandbox start --name codex-work --agent codex
   ```

3. If the failure continues, create a sandbox without `--mount-codex-auth` and
   run `codex login --device-auth` inside it for independent, writable credentials.
   Keep or export the old guest's work before deleting it.

## Other agent state

Managed Codex uses `--no-daemon --dangerously-bypass-approvals-and-sandbox`,
file-backed credentials and guest-local SQLite at `/var/lib/agent-sandbox/codex`.
The launcher turns off update checks so the pinned CLI starts without a prompt. Claude keeps its normal permission prompts.

Config, transcripts, memories, goals and chat indexes stay in the guest. Host and guest each have their own chat list and memory processing. A copy of transcripts cannot restore the full database. See [when files survive](usage.md#stop-restart-and-delete).

We have not tested host and guest SQLite access at the same time through Apple's cross-kernel VirtioFS mounts. Local databases avoid shared WAL locks and memory maps. The Codex Linux NFS guide does not prove this works. See [SQLite WAL requirements](https://www.sqlite.org/wal.html),
[Codex shared-home guidance](https://learn.chatgpt.com/docs/environments/network-file-systems)
and [Apple mount types](https://github.com/apple/container/blob/main/docs/volumes.md).

Custom launches also get `CODEX_SQLITE_HOME`. An explicit `sqlite_home` takes precedence. Save results in a [worker handoff](herdr.md#worker-handoff) before you tear down the guest.

### Shared skills

Skills require `--mount-skills`. Codex links into `~/.agents/skills` also need that
mount. The guest can read but not write shared skills. Each agent finds them in its own way. Host-only macOS
tools, MCP servers or paths referenced by a skill need guest equivalents; host
Codex configuration is not loaded.

Direct links in the host skills directory approve more roots. Their targets
must be direct canonical paths: the launcher rejects chained links and symlinked parents of skills folders. Nested links must stay inside the approved roots and
use paths covered by guest mounts. They never add host shares.
