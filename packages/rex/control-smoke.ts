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
import { homedir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { quote } from "../../scripts/process.ts";
import {
  requireSmokeHost,
  requireSmokeImage,
  smokeGuest,
} from "../../scripts/smoke-preflight.ts";
import {
  findBrowser,
  recordViewport,
} from "../../skills/rex-block-capture/scripts/record-rex-viewport.mjs";
import { BUILD_ARTIFACTS, CLI_ENTRY } from "../cli/src/paths.ts";
import { checkEncoder, pngSize, verifyMovie } from "./capture-media.ts";
import { findRexBinary, rexControlFlavor } from "./session.ts";

const args = new Set(process.argv.slice(2));
const capture = args.has("--capture");
const browser = capture ? findBrowser() : undefined;
if (capture) checkEncoder();
const amber = args.has("--amber");
const configOnly = amber && args.has("--config-only");
const linux = process.platform === "linux";
requireSmokeHost();
if (!configOnly) requireSmokeImage();
mkdirSync(BUILD_ARTIFACTS, { recursive: true });
const output = capture
  ? mkdtempSync(join(BUILD_ARTIFACTS, "rex-control-capture-"))
  : undefined;
const socketDir = realpathSync(mkdtempSync("/tmp/as-rex-"));
const root = amber
  ? mkdtempSync(join(BUILD_ARTIFACTS, "amber-smoke-"))
  : socketDir;
const socket = join(socketDir, "rex.sock");
const endpoint = `unix://${socket}`;
const home = join(root, "home");
const runtime = join(socketDir, "runtime");
const config = join(root, "init.lua");
const names = new Set<string>();
const env = Object.fromEntries(
  Object.entries(process.env).filter(([key]) => !key.startsWith("REX_")),
);
// Keep the installed tools when the test gives Rex its own data directory.
if (amber) {
  env.MISE_DATA_DIR ??= join(
    env.XDG_DATA_HOME || join(homedir(), ".local", "share"),
    "mise",
  );
}
Object.assign(env, {
  HOME: linux ? home : process.env.HOME,
  XDG_CONFIG_HOME: join(root, "config"),
  XDG_DATA_HOME: join(root, "data"),
  XDG_STATE_HOME: join(root, "state-home"),
  XDG_RUNTIME_DIR: runtime,
  REX_CONFIG: config,
  REX_SERVER: endpoint,
  PATH: `${root}:${env.PATH}`,
});
const rex = (...args: string[]) =>
  execFileSync(
    findRexBinary(),
    ["--autostart=false", "-S", endpoint, ...args],
    {
      encoding: "utf8",
      env,
      timeout: 20_000,
    },
  );
let launcher: string | undefined;
const cli = (args: string[]) =>
  execFileSync(
    launcher ?? process.execPath,
    launcher ? args : [CLI_ENTRY, ...args],
    {
      encoding: "utf8",
      env,
      timeout: 60_000,
    },
  );

async function waitFor(description: string, ready: () => boolean) {
  const deadline = Date.now() + 12_000;
  while (Date.now() < deadline) {
    if (ready()) return;
    await delay(100);
  }
  throw new Error(`Timed out waiting for ${description}`);
}

const guest = (name: string) => {
  const result = smokeGuest(name);
  if (result)
    assert.equal(result.labels["dev.agent-container.rex-server"], endpoint);
  return result;
};

let server: ReturnType<typeof spawn> | undefined;
let controller: string | undefined;
try {
  for (const path of [home, runtime]) mkdirSync(path, { mode: 0o700 });
  const fixture = amber
    ? (await import("./amber-fixture.ts")).amberFixture(root, env)
    : undefined;
  if (fixture) {
    launcher = fixture.launcher;
  } else {
    writeFileSync(
      join(root, "agent-sandbox"),
      `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(CLI_ENTRY)} "$@"\n`,
      { mode: 0o700 },
    );
    cli(["register", "rex"]);
  }
  server = spawn(
    findRexBinary(),
    [
      "server",
      "run",
      "--no-fs",
      "--listen",
      endpoint,
      "--restore=false",
      "--config",
      config,
      "--state-dir",
      join(root, "state"),
      "--log-level",
      "error",
    ],
    { env, stdio: "inherit" },
  );
  await once(server, "spawn");
  await waitFor("the disposable Rex socket", () => existsSync(socket));
  await fixture?.install(rex, waitFor);
  await waitFor("the Agent Sandbox block type", () =>
    Boolean(rexControlFlavor(JSON.parse(rex("block", "types", "--json")))),
  );
  rex(
    "do",
    join(import.meta.dirname, "tests/workflows.test.lua"),
    `workflow=${join(import.meta.dirname, "rex/agent_sandbox/workflows.lua")}`,
  );

  const session: string = JSON.parse(
    rex("api", "call", "session.create", '{"label":"Disposable controller"}'),
  ).session_id;
  assert.ok(session);
  controller = session;
  const original = JSON.parse(
    rex(
      "run",
      "-s",
      session,
      "--cwd",
      root,
      "--shell=none",
      "--json",
      "--",
      ...(capture
        ? [
            "/usr/bin/env",
            "-i",
            "PS1=demo $ ",
            "PATH=/usr/bin:/bin",
            "/bin/sh",
            "-i",
          ]
        : ["/bin/sleep", "600"]),
    ),
  ).block_ids[0];
  const open = (
    session: string,
    opened = JSON.parse(cli(["ui", "--session", session, "--json"])).data,
  ) => {
    assert.match(opened.block, /^block:/);
    assert.equal(opened.rex_session, session);
    const target = ["-s", session, "-b", opened.block];
    const resize = (columns: number, rows: number) =>
      rex(
        "block",
        "call",
        ...target,
        "resize",
        JSON.stringify({ columns, rows }),
      );
    const screen = (format = "text") =>
      rex("capture", ...target, "--trim", "--format", format);
    const press = (...keys: string[]) =>
      rex("send-key", ...target, "--action", "press", ...keys);
    const shown = async (text: string) => {
      try {
        await waitFor(text, () => screen().includes(text));
      } catch (error) {
        console.error(screen());
        throw error;
      }
    };
    const highlight = async (label: string) => {
      for (let move = 0; move < 10; move++) {
        if (screen().includes("› " + label)) {
          return;
        }
        press("down");
        await delay(80);
      }
      throw new Error(`Could not select ${label}\n${screen()}`);
    };
    const select = async (label: string) => {
      await highlight(label);
      press("enter");
    };
    return {
      block: opened.block,
      resize,
      screen,
      press,
      shown,
      select,
      highlight,
    };
  };
  const openAction = (screen?: string) =>
    JSON.parse(
      rex(
        "do",
        "-s",
        session,
        "-b",
        original,
        "--origin",
        "palette",
        "--json",
        "open_agent_sandbox",
        ...(screen ? [`screen=${screen}`] : []),
      ),
    );
  const focused = (block: string) => {
    const view = JSON.parse(
      rex(
        "api",
        "call",
        "session.view",
        JSON.stringify({ session_id: session }),
      ),
    );
    return view.windows.some(
      (window: { window_id: string; focused_block_id: string }) =>
        window.window_id === view.active_window_id &&
        window.focused_block_id === block,
    );
  };
  const shortcut = open(session, openAction("launch"));
  shortcut.resize(100, 24);
  await shortcut.shown("Launch Agent Sandbox: Program");
  shortcut.press("esc");
  await shortcut.shown("Manage sandboxes");
  shortcut.press("esc");
  await waitFor("focus after closing the shortcut", () => focused(original));

  const cancel = open(session, openAction("launch"));
  cancel.resize(100, 24);
  await cancel.shown("Launch Agent Sandbox: Program");
  await cancel.select("Shell");
  await cancel.shown("Launch Shell");
  await cancel.select("Resources and startup");
  await cancel.shown("Delete on stop");
  await cancel.select("CPUs");
  cancel.press("2", "enter");
  await cancel.shown("Resources and startup");
  cancel.press("esc");
  await cancel.shown("2 CPUs");
  await cancel.select("Git commit identity");
  await cancel.shown("Email");
  cancel.press("esc");
  await cancel.shown("Launch Shell");
  cancel.press("esc");
  await cancel.shown("Launch Agent Sandbox: Program");
  cancel.press("ctrl+q");
  await waitFor("focus after Ctrl+Q", () => focused(original));

  type Viewport = {
    columns: number;
    rows: number;
    show: (html: string, still?: string) => Promise<void>;
  };

  async function run(view: Viewport) {
    const name = `sandbox-demo-${randomUUID().slice(0, 8)}`;
    names.add(name);
    const manager = open(session, openAction());
    manager.resize(view.columns, view.rows);
    await manager.shown("Launch a sandbox");
    await manager.shown("Stop a running sandbox (0)");
    assert.ok(!manager.screen().includes("Inspect this sandbox"));
    await waitFor("focus in Agent Sandbox", () => focused(manager.block));
    await view.show(manager.screen("html"), "menu");
    await manager.select("Launch a sandbox");
    await manager.shown("Launch Agent Sandbox: Program");
    await manager.highlight("Shell");
    await view.show(manager.screen("html"));
    manager.press("enter");
    await manager.shown("Launch Shell");
    await manager.select("Checkout");
    await manager.shown("None");
    await manager.select("None");
    await manager.shown("Launch Shell");
    await manager.select("Sandbox name");
    await manager.shown("Sandbox name");
    manager.press("ctrl+a", "ctrl+k", ...name, "enter");
    await manager.shown("Launch sandbox");
    await manager.highlight("Launch sandbox");
    await manager.shown("None");
    await manager.shown("Disabled");
    await view.show(manager.screen("html"), "launch");
    manager.press("enter");
    await manager.shown("Sandbox ready");
    await manager.shown("Stop a running sandbox (1)");
    const launched = guest(name);
    assert.ok(launched);
    assert.equal(launched.state, "running");
    assert.equal(
      launched.labels["dev.agent-container.rex-login"],
      "Guest only",
    );
    assert.equal(
      launched.labels["dev.agent-container.nested-containers"],
      undefined,
    );
    assert.equal(launched.labels["dev.agent-container.checkout"], "/workspace");
    await view.show(manager.screen("html"));

    if (linux) {
      const sandbox = launched.labels["dev.agent-container.rex-session"];
      assert.ok(sandbox);
      const inspector = open(sandbox);
      inspector.resize(view.columns, view.rows);
      await inspector.shown("Inspect this sandbox");
      await inspector.select("Inspect this sandbox");
      await inspector.shown("Login sharing: Guest only");
      const detail = inspector.screen();
      assert.match(detail, /^Sandbox access[^\S\n]*$/m);
      assert.match(detail, /No configured mounts/);
      assert.match(detail, /Stopping keeps guest files/);
      await view.show(inspector.screen("html"), "inspect");
      inspector.press("esc");
      await inspector.shown("Manage sandboxes");
    }

    await manager.select("Stop a running sandbox");
    await manager.shown("Stop Agent Sandbox");
    await manager.select(name);
    await manager.shown(`Stop ${name}?`);
    await view.show(manager.screen("html"));
    await manager.select("Cancel");
    await manager.shown("Manage sandboxes");
    assert.equal(guest(name)?.state, "running");

    await manager.highlight("Stop a running sandbox");
    await view.show(manager.screen("html"));
    manager.press("enter");
    await manager.shown("Stop Agent Sandbox");
    await manager.select(name);
    await manager.shown(`Stop ${name}?`);
    await manager.highlight("Stop sandbox");
    await view.show(manager.screen("html"), "stop");
    manager.press("enter");
    await manager.shown(`Stopped sandbox ${name}`);
    await manager.shown("Start a stopped sandbox (1)");
    assert.equal(guest(name)?.state, "stopped");

    await view.show(manager.screen("html"));
    await manager.select("Start a stopped sandbox");
    await manager.shown("Start Agent Sandbox");
    await manager.highlight(name);
    await view.show(manager.screen("html"));
    manager.press("enter");
    await manager.shown(`Started sandbox ${name}`);
    assert.equal(guest(name)?.state, "running");
    await view.show(manager.screen("html"), "restarted");
    manager.press("esc");
    await waitFor("focus to return to the original terminal", () =>
      focused(original),
    );
    cli(["delete", "--name", name, "--json"]);
    assert.equal(guest(name), undefined);
    names.delete(name);
  }

  if (configOnly) {
    console.log(
      "Rex opened the Amber block and returned focus after closing it.",
    );
  } else {
    if (output) {
      const desktop = linux ? "linux-desktop" : "macos-desktop";
      for (const [layout, width, height] of [
        [desktop, 1280, 800],
        ["iphone-viewport", 430, 932],
      ] as const) {
        const prefix = join(output, layout);
        const video = prefix + ".mp4";
        const source = ["-s", session, "-b", original];
        const terminal = (format: string) =>
          rex("capture", ...source, "--trim", "--format", format);
        await recordViewport(
          {
            video,
            width,
            height,
            mobile: width === 430,
            sessionTitle: "Sandbox demo",
            blockTitle: "Agent Sandbox",
            bounds: [0.08, 0.09, 0.84, 0.8],
            chrome: browser,
          },
          async (
            { columns, rows, originColumns, originRows },
            render,
            captureStill,
          ) => {
            rex(
              "block",
              "call",
              ...source,
              "resize",
              JSON.stringify({ columns: originColumns, rows: originRows }),
            );
            rex("send", ...source, "--submit", "printf '\\033[2J\\033[H'");
            await waitFor(
              "a clean demo prompt",
              () => terminal("text").trim() === "demo $",
            );
            await render(terminal("html"), false);
            await delay(650);
            await run({
              columns,
              rows,
              async show(html, still) {
                await render(html, true);
                if (still) {
                  const file = prefix + "-" + still + ".png";
                  await captureStill(file);
                  assert.deepEqual(pngSize(file), [width, height]);
                }
                await delay(1100);
              },
            });
            rex("send", ...source, "--submit", "echo ready");
            await waitFor("terminal output after close", () =>
              /^ready$/m.test(terminal("text")),
            );
            await render(terminal("html"), false);
            await delay(1200);
          },
        );
        verifyMovie(video, width, height);
      }
      console.log(`Live Rex block captures saved in ${output}`);
    } else {
      await run({ columns: 100, rows: 32, show: async () => {} });
    }
    console.log(
      `Rex block verified: open, launch, ${linux ? "inspection, " : ""}cancel stop, stop, restart and focus restoration.`,
    );
  }
} finally {
  try {
    for (const name of names) {
      if (guest(name)) cli(["delete", "--name", name, "--json"]);
    }
    if (controller) {
      rex("kill", controller);
      assert.deepEqual(JSON.parse(rex("ls", "--json")).sessions, []);
    }
  } finally {
    if (server?.pid && server.exitCode === null && server.signalCode === null) {
      const exited = once(server, "exit");
      server.kill();
      await exited;
    }
    rmSync(root, { recursive: true, force: true });
    if (socketDir !== root) rmSync(socketDir, { recursive: true, force: true });
  }
}
