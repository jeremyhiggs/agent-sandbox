import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { CLI_ENTRY } from "../packages/cli/src/paths.ts";
import { ARTIFACT_LIMIT } from "../packages/cli/src/rex-artifacts.ts";

if (process.platform === "linux") {
  test("Rex preview uses inspected mounts and requires approval for each artifact", () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "rex-preview-")));
    try {
      const home = join(root, "home");
      const host = join(home, "agent-sandbox-artifacts");
      const guest = join(root, "guest");
      const config = join(root, "inspect.json");
      const log = join(root, "exec.log");
      mkdirSync(home);
      for (const path of [host, guest]) mkdirSync(path, { mode: 0o700 });
      const endpoint = "unix:///tmp/disposable-rex.sock";
      const session = "session:1c43574a-f1a7-4a81-b185-4119c6a4e2fb";
      const id = "a".repeat(64);
      const snapshot = {
        Id: id,
        Name: "fixture",
        Config: {
          Labels: {
            "dev.agent-container.managed": "true",
            "dev.agent-container.rex-session": session,
            "dev.agent-container.rex-server": endpoint,
            "dev.agent-container.rex-login": "Guest only",
            "dev.agent-container.rex-artifacts": "true",
          },
        },
        Mounts: [],
        HostConfig: { AutoRemove: false },
        State: { Status: "running", Running: true },
      };
      writeFileSync(
        join(root, "podman"),
        `#!/usr/bin/env node
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { spawnSync } = require("node:child_process");
const [remote, command, ...args] = process.argv.slice(2);
assert.equal(remote, "--remote=false");
const info = JSON.parse(fs.readFileSync(${JSON.stringify(config)}, "utf8"));
if (command === "info") {
  console.log("true");
} else if (command === "ps") {
  console.log(JSON.stringify([{ Names: [info.Name], State: info.State.Status, Labels: info.Config.Labels }]));
} else if (command === "container") {
  assert.deepEqual(args, ["inspect", "fixture"]);
  console.log(JSON.stringify([info]));
} else {
  assert.equal(command, "exec");
  const node = args.indexOf("/usr/bin/node");
  assert.equal(args[node - 1], info.Id);
  const child = args.slice(node + 1);
  const operation = child.indexOf("--") + 1;
  assert.equal(child[operation + 1], "/tmp/agent-sandbox-artifacts");
  // The fixture lives under a mounted /tmp. Use its private directory as the
  // root of the simulated guest, so the helper still checks mount boundaries.
  child[2] = 'const fixtureFs = require("node:fs"); const fixtureOpen = fixtureFs.openSync; ' +
    'fixtureFs.openSync = (path, ...args) => fixtureOpen(path === "/" ? ' +
    JSON.stringify(${JSON.stringify(root)}) + ' : path, ...args); ' + child[2];
  child[operation + 1] = "/guest";
  fs.appendFileSync(${JSON.stringify(log)}, child[operation] + "\\n");
  const result = spawnSync(process.execPath, child, {
    stdio: "inherit",
    env: { PATH: "/usr/bin:/bin" },
  });
  process.exitCode = result.status ?? 1;
}
`,
        { mode: 0o700 },
      );
      const writeSnapshot = (overrides: object = {}) =>
        writeFileSync(config, JSON.stringify({ ...snapshot, ...overrides }));
      const cli = (args: string[] = [], preview = "1", server = endpoint) => {
        const result = spawnSync(
          process.execPath,
          [CLI_ENTRY, "rex-preview", "--json", "--session=" + session, ...args],
          {
            env: {
              HOME: home,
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
      const importArgs = ["--direction=import", "--file=fixture.txt"];
      assert.match(cli([], "0").error.message, /requires opt-in/);
      writeSnapshot();
      assert.match(
        cli([], "1", "unix:///tmp/other.sock").error.message,
        /managed sandbox/,
      );
      assert.equal(cli().data.artifacts, true);
      for (const overrides of [
        { State: { Status: "exited", Running: false } },
        {
          Mounts: [
            { Source: "/host/fixture", Destination: "/fixture", RW: false },
          ],
        },
        {
          Config: {
            Labels: {
              ...snapshot.Config.Labels,
              "dev.agent-container.rex-login":
                "Host Codex login (read-only mount)",
            },
          },
        },
        { Config: { Labels: snapshot.Config.Labels, Secrets: [{}] } },
      ]) {
        writeSnapshot(overrides);
        assert.match(
          cli(importArgs).error.message,
          /Artifact transfer requires/,
        );
      }
      writeSnapshot({
        Mounts: [
          { Source: "/host/fixture", Destination: "/fixture", RW: false },
        ],
        HostConfig: { AutoRemove: true, Tmpfs: { "/scratch": "rw,noexec" } },
        State: { Status: "exited", Running: false },
        Config: {
          Labels: {
            ...snapshot.Config.Labels,
            "dev.agent-container.rex-login":
              "Host Codex login (read-only mount)",
          },
        },
      });
      assert.deepEqual(cli().data, {
        name: "fixture",
        state: "stopped",
        login: "Host Codex login (read-only mount)",
        mounts: [
          { source: "/host/fixture", target: "/fixture", mode: "ro" },
          { source: "tmpfs", target: "/scratch", mode: "rw" },
        ],
        auto_remove: true,
        artifacts: false,
      });
      assert.equal(existsSync(log), false);
      writeSnapshot();
      const hostFile = join(host, "fixture.txt");
      const guestFile = join(guest, "fixture.txt");
      writeFileSync(hostFile, "fixture\n");
      const initial = cli(importArgs);
      assert.equal(initial.ok, true, initial.error?.message);
      const old = initial.data;
      assert.equal(old.bytes, 8);
      assert.equal(readFileSync(log, "utf8"), "absent\n");
      assert.equal(existsSync(guestFile), false);
      writeFileSync(hostFile, "fixture updated\n");
      assert.match(
        cli([...importArgs, "--approve=" + old.review_id]).error.message,
        /review changed/,
      );
      assert.equal(existsSync(guestFile), false);
      const fresh = cli(importArgs).data;
      assert.equal(
        cli([...importArgs, "--approve=" + fresh.review_id]).data.transferred,
        true,
      );
      assert.equal(readFileSync(guestFile, "utf8"), "fixture updated\n");
      assert.match(
        cli([...importArgs, "--approve=" + fresh.review_id]).error.message,
        /Guest artifact check failed/,
      );
      const exportArgs = ["--direction=export", "--file=reply.txt"];
      writeFileSync(join(guest, "reply.txt"), "fixture reply\n");
      const before = readFileSync(log, "utf8");
      const reviewed = cli(exportArgs).data;
      assert.equal(readFileSync(log, "utf8"), before + "metadata\n");
      assert.equal(existsSync(join(host, "reply.txt")), false);
      assert.equal(
        cli([...exportArgs, "--approve=" + reviewed.review_id]).data
          .transferred,
        true,
      );
      assert.equal(
        readFileSync(join(host, "reply.txt"), "utf8"),
        "fixture reply\n",
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("artifact policy rejects unsafe paths, links, oversized files and existing destinations", async () => {
    const { artifactFile } = await import(
      "../packages/cli/src/rex-artifacts.ts"
    );
    const fs = await import("node:fs");
    const root = realpathSync(mkdtempSync(join(tmpdir(), "rex-artifact-")));
    try {
      const folder = join(root, "artifacts");
      mkdirSync(folder, { mode: 0o700 });
      const outside = join(root, "outside.txt");
      writeFileSync(outside, "outside\n");
      const check = (name: string, directory = folder) =>
        artifactFile(fs, "metadata", directory, name, ARTIFACT_LIMIT);
      assert.throws(() => check("../outside.txt"), /Invalid artifact path/);
      symlinkSync(root, join(folder, "redirect"));
      assert.throws(
        () => check("outside.txt", join(folder, "redirect")),
        /ENOTDIR|ELOOP/,
      );
      symlinkSync(outside, join(folder, "symlink.txt"));
      assert.throws(() => check("symlink.txt"), /ELOOP/);
      linkSync(outside, join(folder, "hardlink.txt"));
      assert.throws(() => check("hardlink.txt"), /one link/);
      writeFileSync(
        join(folder, "large.txt"),
        Buffer.alloc(ARTIFACT_LIMIT + 1),
      );
      assert.throws(() => check("large.txt"), /size limit/);
      assert.throws(
        () =>
          artifactFile(
            fs,
            "write",
            folder,
            "symlink.txt",
            ARTIFACT_LIMIT,
            Buffer.from("replacement"),
          ),
        /EEXIST/,
      );
      assert.equal(readFileSync(outside, "utf8"), "outside\n");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
}
