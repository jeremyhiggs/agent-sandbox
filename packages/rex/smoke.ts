import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { run } from "../../scripts/process.ts";
import {
  developmentArgs,
  requireSmokeHost,
  requireSmokeImage,
} from "../../scripts/smoke-preflight.ts";
import { CLI_ENTRY } from "../cli/src/paths.ts";
import { findRexBinary } from "./session.ts";

type Terminal = { rex_session: string; terminal: string };
type Container = {
  configuration: { id: string; labels: Record<string, string> };
  status: { state: string };
};

async function waitFor(description: string, ready: () => boolean) {
  const deadline = Date.now() + 12_000;
  while (!ready()) {
    if (Date.now() >= deadline)
      throw new Error(`Timed out waiting for ${description}`);
    await setTimeout(200);
  }
}

requireSmokeHost();
const rexBinary = findRexBinary();
requireSmokeImage();
// A short path leaves room for the macOS Unix socket path limit.
const root = realpathSync(mkdtempSync("/tmp/agent-sandbox-rex-"));
const socket = join(root, "rex.sock");
const endpoint = pathToFileURL(socket).href.replace(/^file:/, "unix:");
const config = join(root, "init.lua");
const work = join(root, "work");
const home = join(root, "home");
const name = `rex-smoke-${randomUUID().slice(0, 8)}`;
const env = Object.fromEntries(
  Object.entries(process.env).filter(([key]) => !key.startsWith("REX_")),
);
env.REX_SERVER = endpoint;

const options = { env, encoding: "utf8", timeout: 60_000 } as const;
const rex = (...args: string[]) =>
  execFileSync(rexBinary, ["--autostart=false", ...args], options);
const cli = (command: string, ...args: string[]) =>
  JSON.parse(
    execFileSync(
      process.execPath,
      [
        CLI_ENTRY,
        ...developmentArgs([command, "--json", "--name", name, ...args]),
      ],
      options,
    ),
  ).data;
const container = () =>
  (
    JSON.parse(
      run("container", ["ls", "--all", "--format", "json"]),
    ) as Container[]
  ).find((entry) => entry.configuration.id === name);
const expectOutput = (block: string, expected: string) =>
  waitFor(expected, () =>
    rex("capture", "-b", block, "--trim").includes(expected),
  );

let server: ReturnType<typeof spawn> | undefined;
let attemptedLaunch = false;
try {
  mkdirSync(home);
  mkdirSync(work);
  run("git", ["init", "-q", work]);
  writeFileSync(join(work, "fixture.txt"), "checkout-ok\n");
  writeFileSync(config, "-- Isolated Rex smoke test.\n");
  const child = spawn(
    rexBinary,
    [
      "server",
      "run",
      "--listen",
      endpoint,
      "--state-dir",
      join(root, "state"),
      "--config",
      config,
      "--restore=false",
      "--log-level",
      "error",
    ],
    { env, stdio: "inherit" },
  );
  server = child;
  await once(child, "spawn");
  await waitFor("the isolated Rex socket", () => {
    if (child.exitCode !== null || child.signalCode !== null)
      throw new Error("The isolated Rex server exited before it was ready.");
    return existsSync(socket);
  });
  assert.equal(JSON.parse(rex("whoami", "--json")).endpoint, endpoint);
  rex(
    "do",
    join(import.meta.dirname, "palette.test.lua"),
    `palette=${join(import.meta.dirname, "palette.lua")}`,
  );

  attemptedLaunch = true;
  const launched: Terminal = cli(
    "run",
    "--rex",
    "--home",
    home,
    "--mount-git",
    work,
    "--exec",
    "sh",
    "-c",
    String.raw`stty -echo; printf 'READY:%s:%s\n' "$(uname -s)" "$(cat fixture.txt)"; IFS= read -r payload; printf 'REPLY:%s\n' "$payload"`,
  );
  await expectOutput(launched.terminal, "READY:Linux:checkout-ok");
  rex("send", "-b", launched.terminal, "--", "ping-from-rex");
  rex("send-key", "-b", launched.terminal, "enter");
  await expectOutput(launched.terminal, "REPLY:ping-from-rex");
  assert.equal(container()?.status.state, "running");

  const second: Terminal = cli(
    "shell",
    "--detach",
    "--exec",
    "printf",
    "SECOND_PANE_OK",
  );
  assert.equal(second.rex_session, launched.rex_session);
  assert.notEqual(second.terminal, launched.terminal);
  await expectOutput(second.terminal, "SECOND_PANE_OK");
  cli("stop");
  assert.equal(container()?.status.state, "stopped");

  const restarted: Terminal = cli(
    "start",
    "--detach",
    "--exec",
    "printf",
    "RESTARTED_OK",
  );
  assert.equal(restarted.rex_session, launched.rex_session);
  assert.notEqual(restarted.terminal, second.terminal);
  assert.notEqual(restarted.terminal, launched.terminal);
  await expectOutput(restarted.terminal, "RESTARTED_OK");
  assert.equal(container()?.status.state, "running");

  cli("delete");
  assert.equal(container(), undefined);
  assert.deepEqual(JSON.parse(rex("ls", "--json")).sessions, []);
  console.log(
    "Rex round trip, checkout mount, pane reuse, stop, restart, and deletion passed.",
  );
} finally {
  try {
    const leftover = attemptedLaunch ? container() : undefined;
    if (leftover) {
      assert.equal(
        leftover.configuration.labels["dev.agent-container.rex-server"],
        endpoint,
        "Refusing to delete a sandbox from another test",
      );
      run("container", ["delete", "--force", name]);
    }
  } finally {
    if (server?.pid && server.exitCode === null && server.signalCode === null) {
      const exited = once(server, "exit");
      server.kill();
      await exited;
    }
    rmSync(root, { recursive: true, force: true });
  }
}
