import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { CLI_ENTRY } from "../packages/cli/src/paths.ts";
import { rexPaneProcess } from "../packages/rex/session.ts";

test("Rex resolves the local pane process directory and rejects invalid PIDs", () => {
  const pane = rexPaneProcess(String(process.pid));
  assert.equal(pane?.cwd, realpathSync(process.cwd()));
  assert.ok(pane?.name);
  assert.equal(rexPaneProcess("0"), undefined);
  assert.equal(rexPaneProcess("1,2"), undefined);
});

if (process.platform === "linux") {
  test("Rex inspector reports only the selected managed sandbox and its actual mounts", () => {
    const root = mkdtempSync(join(tmpdir(), "rex-inspect-"));
    try {
      const endpoint = "unix:///tmp/disposable-rex.sock";
      const session = "session:1c43574a-f1a7-4a81-b185-4119c6a4e2fb";
      const snapshot = {
        Id: "a".repeat(64),
        Name: "fixture",
        Config: {
          Labels: {
            "dev.agent-container.managed": "true",
            "dev.agent-container.rex-session": session,
            "dev.agent-container.rex-server": endpoint,
            "dev.agent-container.rex-login":
              "Host Codex login (read-only mount)",
          },
        },
        Mounts: [
          { Source: "/fixture/source", Destination: "/workspace", RW: false },
        ],
        HostConfig: { AutoRemove: true, Tmpfs: { "/scratch": "rw,noexec" } },
        State: { Status: "exited" },
      };
      const fixture = join(root, "inspect.json");
      writeFileSync(fixture, JSON.stringify(snapshot));
      writeFileSync(
        join(root, "podman"),
        `#!/bin/sh
[ "$1" = --remote=false ] || exit 4
case "$2 $3" in
  'info --format') printf 'true\\n' ;;
  'ps --all') printf '%s\\n' '${JSON.stringify([{ Names: [snapshot.Name], Labels: snapshot.Config.Labels }])}' ;;
  'container inspect') printf '[%s]\\n' "$(cat "${fixture}")" ;;
  *) exit 4 ;;
esac
`,
        { mode: 0o700 },
      );
      const cli = (preview = "1", server = endpoint, args: string[] = []) => {
        const result = spawnSync(
          process.execPath,
          [CLI_ENTRY, "rex-preview", "--json", "--session=" + session, ...args],
          {
            env: {
              PATH: `${root}:${dirname(process.execPath)}:/usr/bin:/bin`,
              AGENT_SANDBOX_REX_PREVIEW: preview,
              REX_SERVER: server,
            },
            encoding: "utf8",
            timeout: 10_000,
          },
        );
        const reply = JSON.parse(result.stdout);
        assert.equal(reply.ok, result.status === 0, result.stderr);
        return reply;
      };
      assert.match(cli("0").error.message, /requires opt-in/);
      assert.match(
        cli("1", "unix:///tmp/other.sock").error.message,
        /managed sandbox/,
      );
      assert.match(
        cli("1", endpoint, ["--direction=export"]).error.message,
        /Unknown option/,
      );
      assert.deepEqual(cli().data, {
        name: "fixture",
        state: "stopped",
        login: "Host Codex login (read-only mount)",
        mounts: [
          { source: "/fixture/source", target: "/workspace", mode: "ro" },
          { source: "tmpfs", target: "/scratch", mode: "rw" },
        ],
        auto_remove: true,
      });
      writeFileSync(
        fixture,
        JSON.stringify({
          ...snapshot,
          Config: {
            Labels: {
              ...snapshot.Config.Labels,
              "dev.agent-container.rex-session": "other",
            },
          },
        }),
      );
      assert.match(cli().error.message, /sandbox changed/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
}
