import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { quote } from "../../scripts/process.ts";
import { CLI_ENTRY } from "../cli/src/paths.ts";
import { findRexBinary } from "./session.ts";

const rex = findRexBinary();
const root = realpathSync(mkdtempSync("/tmp/as-register-"));
const configDir = join(root, "config/rex");
const config = join(configDir, "init.lua");
const target = join(root, "settings.lua");
const runtime = join(root, "run");
const socket = `unix://${runtime}/rex/server.sock`;
const original =
  'rex.action({name = "fixture", title = "Fixture", run = function() end})\n';
const env = {
  ...Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.startsWith("REX_")),
  ),
  HOME: root,
  XDG_CONFIG_HOME: join(root, "config"),
  XDG_RUNTIME_DIR: runtime,
};
const options = { env, encoding: "utf8", timeout: 30_000 } as const;
const query = (...args: string[]) =>
  JSON.parse(
    execFileSync(rex, ["--autostart=false", "-S", socket, ...args], options),
  );
const register = (bin: string, alternate?: string) => {
  mkdirSync(bin, { recursive: true });
  writeFileSync(
    join(bin, "agent-sandbox"),
    `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(CLI_ENTRY)} "$@"\n`,
    { mode: 0o700 },
  );
  return JSON.parse(
    execFileSync(process.execPath, [CLI_ENTRY, "register", "rex", "--json"], {
      ...options,
      env: {
        ...env,
        PATH: `${bin}:${process.env.PATH}`,
        REX_CONFIG: alternate,
        REX_SERVER: `unix://${root}/unused.sock`,
      },
    }),
  ).data.message as string;
};
const proc = () => query("server", "status", "--json");
const plugin = () => {
  const status = proc();
  const plugin = status.plugins.find(
    (item: { name: string }) => item.name === "agent-sandbox-control",
  );
  assert.ok(plugin?.pid);
  assert.ok(
    query("actions", "--json").actions.some(
      (action: { name: string }) => action.name === "open_agent_sandbox",
    ),
  );
  return { pid: plugin.pid, instance: status.instance_id };
};

let server: ReturnType<typeof spawn> | undefined;
try {
  mkdirSync(configDir, { recursive: true });
  mkdirSync(join(runtime, "rex"), { recursive: true, mode: 0o700 });
  writeFileSync(target, original, { mode: 0o640 });
  chmodSync(target, 0o640);
  symlinkSync(target, config);
  server = spawn(
    rex,
    [
      "server",
      "run",
      "--listen",
      socket,
      "--config",
      config,
      "--no-fs",
      "--restore=false",
      "--state-dir",
      join(root, "state"),
      "--log-level",
      "error",
    ],
    { env, stdio: "inherit" },
  );
  await once(server, "spawn");
  const deadline = Date.now() + 5_000;
  while (!existsSync(join(runtime, "rex/server.sock"))) {
    assert.ok(Date.now() < deadline && server.exitCode === null);
    await delay(50);
  }
  const local = JSON.parse(
    execFileSync(rex, ["--autostart=false", "whoami", "--json"], options),
  );
  assert.equal(local.endpoint, socket);
  const initial = proc().instance_id;
  const session = query(
    "api",
    "call",
    "session.create",
    '{"label":"Keep this fixture"}',
  ).session_id;
  const terminal = query(
    "run",
    "-s",
    session,
    "--shell=none",
    "--json",
    "--",
    "/bin/sleep",
    "120",
  ).block_ids[0];
  const bin = join(root, "bin");
  assert.match(register(bin), /Reloaded Rex and verified/);
  const first = plugin();
  assert.equal(first.instance, initial);
  assert.ok(lstatSync(config).isSymbolicLink());
  assert.equal(lstatSync(target).mode & 0o777, 0o640);
  const installed = readFileSync(config, "utf8");
  assert.ok(installed.startsWith(original));
  assert.match(register(bin), /already loaded/);
  assert.deepEqual(plugin(), first);

  assert.match(register(join(root, "bin-new")), /Reloaded Rex and verified/);
  const second = plugin();
  assert.equal(second.instance, initial);
  assert.notEqual(second.pid, first.pid);
  assert.equal(readFileSync(config, "utf8"), installed);

  const alternate = join(root, "alternate/init.lua");
  assert.match(register(bin, alternate), /Reload skipped/);
  assert.deepEqual(plugin(), second);
  assert.equal(readFileSync(config, "utf8"), installed);
  assert.ok(
    query("ls", "--json").sessions.some(
      (entry: { session_id: string }) => entry.session_id === session,
    ),
  );
  assert.equal(
    query("block", "inspect", "-s", session, terminal, "--json").block.block_id,
    terminal,
  );
  execFileSync(
    rex,
    ["--autostart=false", "-S", socket, "kill", session],
    options,
  );
  assert.deepEqual(
    query(
      "do",
      join(import.meta.dirname, "control.test.lua"),
      `control=${join(import.meta.dirname, "lua/agent_sandbox/control.lua")}`,
      "--json",
    ),
    { ok: true },
  );
  console.log(
    "Rex registration and reload verified on the same disposable server.",
  );
} finally {
  if (server?.pid && server.exitCode === null && server.signalCode === null) {
    const done = once(server, "exit");
    server.kill();
    await done;
  }
  rmSync(root, { recursive: true, force: true });
}
