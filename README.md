# Agent Sandbox

Run Bash, Codex, Claude Code, OpenCode or Antigravity in a Linux sandbox.
Stop it at the end of the day and start it again with your files and tools
in place.

- [Usage guide](docs/usage.md)
- [Keyboard shortcuts](#keyboard-shortcuts)
- [Configuration](docs/usage.md#configuration)
- [Changelog](CHANGELOG.md)

## Install

Install Git and [Mise](https://mise.jdx.dev) 2026.11.12 or later.
Use Apple Container on Apple silicon or [rootless Podman on Linux x86_64](docs/usage.md#linux-x86_64).

```sh
mise use -g github:jeremyhiggs/agent-sandbox@0.5.0
mise x -- agent-sandbox --version
```

To test this branch before release, [build the package from source](docs/usage.md#build-from-source-for-development).
Use that package for the Rex menus in this guide.

Activate Mise in your shell. To add the app you use, run `agent-sandbox register rex`
or `agent-sandbox register herdr`. The Rex block needs Rex Server 1.1 preview 4
or later.

**Using [Amber](docs/usage.md#amber-registration)?** Skip `register rex`.
Amber loads the Lua plugin. Install the matching release with Mise or
[unpack the whole archive](docs/usage.md#manual-release-installation) on the
Rex host. The launcher needs the files beside it to build and run images.

## Launch a sandbox

| Where                                              | How to start                              | Checkout                            | Host login    | Nested containers |
| -------------------------------------------------- | ----------------------------------------- | ----------------------------------- | ------------- | ----------------- |
| [Rex](docs/usage.md#rex-supervision)               | **Agent Sandbox…** → **Launch a sandbox** | Current checkout, writable if found | On for agents | Off               |
| [Herdr](docs/usage.md#herdr)                       | **Launch Agent Sandbox…**                 | Choose at launch                    | Off           | On                |
| [Terminal](docs/usage.md#create-and-use-a-sandbox) | `agent-sandbox run --name work`           | None                                | Off           | On                |

Rex starts with the active agent and the Git checkout in the focused pane.
To work without host files, set **Program** to **Shell** and **Checkout**
to **None**. Review the settings and choose **Launch sandbox**.
Select **Git commit identity** to check the author and committer.

**A writable checkout lets the guest change your host files and Git history.**
The guest can use any login you share. Review [mounts and logins](docs/sharing.md)
before you launch. Claude Code and OpenCode need a file to reuse a login.

## Keyboard shortcuts

These keys apply while the Rex block has focus.

| Key    | Agent Sandbox                      | Quick Open                    | Worktree Launcher                      |
| ------ | ---------------------------------- | ----------------------------- | -------------------------------------- |
| ↑ / ↓  | Move through active rows           | Move through results          | Move through the list                  |
| Enter  | Choose, edit or save               | Choose a file or viewer       | Select or confirm                      |
| Esc    | Go back or close the main menu     | Go back to search or close it | Go back or dismiss                     |
| Ctrl+Q | Close the block                    | Close the picker              | Close the overlay or temporary tab     |
| Ctrl+R | Refresh counts, projects or mounts | Refresh results               | Refresh repositories or fetch branches |

Closing the block leaves the sandbox running. [See the Rex controls](docs/usage.md#keyboard-shortcuts).

## Work from the terminal

Start Codex in your current checkout. Sign in inside the guest.

```sh
agent-sandbox run --name feature --agent codex --mount-git
```

From another host terminal, open a shell or check what is running.

```sh
agent-sandbox shell --name feature
agent-sandbox terminals --name feature
```

Use `agent-sandbox stop --name feature` to end the processes.
Use `agent-sandbox start --name feature --agent codex` to start a new one.
**If you used `--rm`, stopping deletes the guest.**

## Guides

- [Set CPU, memory, DNS, ports and mounts](docs/usage.md#configuration)
- [Run a command or reconnect to a terminal](docs/usage.md#create-and-use-a-sandbox)
- [Supervise work in Herdr](docs/herdr.md) · [Open a Rex session](docs/usage.md#rex-supervision)
- [Save work and remove a sandbox](docs/usage.md#stop-restart-and-delete)
- [Install the Codex skill](docs/usage.md#codex-discovery) · [Add tools to an image](docs/base-image.md)
- [Build, test and release](docs/verification.md) · [Dependency locks](docs/reproducibility.md) · [Rex capture skill](skills/rex-block-capture/SKILL.md)
