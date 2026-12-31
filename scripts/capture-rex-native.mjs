import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { setTimeout as sleep } from "node:timers/promises";
import {
  checkEncoder,
  ffmpeg,
  pngSize,
  verifyMovie,
} from "../packages/rex/capture-media.ts";
import { supportsRexControl } from "../packages/rex/session.ts";
import { captureLock } from "./capture-lock.ts";
import { executable, quote } from "./process.ts";
import { requireSmokeImage, smokeGuest } from "./smoke-preflight.ts";

function copyCaptureApp(source, dest, identifier) {
  execFileSync("ditto", [source, dest]);
  const plist = dest + "/Contents/Info.plist";
  const settings = JSON.parse(
    execFileSync("plutil", ["-convert", "json", "-o", "-", plist]),
  );
  for (const key of [
    "CFBundleURLTypes",
    "NSServices",
    "NSDockTilePlugIn",
    "NSUserActivityTypes",
  ])
    delete settings[key];
  settings.CFBundleIdentifier = identifier;
  settings.SUEnableAutomaticChecks = false;
  writeFileSync(plist, JSON.stringify(settings));
  execFileSync("plutil", ["-convert", "xml1", plist]);
  execFileSync("codesign", ["--force", "--sign", "-", dest]);
  return dest + "/Contents/MacOS/" + settings.CFBundleExecutable;
}
const repo = process.cwd();
assert(
  process.platform === "darwin" && process.arch === "arm64",
  "Use an Apple silicon Mac.",
);
checkEncoder();
for (const binary of ["peekaboo", "rex"]) executable(binary);
requireSmokeImage();
const lock = "/private/tmp/multiplexer-capture-" + process.getuid() + ".lock";
mkdirSync(repo + "/.artifacts", { recursive: true });
const signal = captureLock(lock);
const delay = (ms) => sleep(ms, undefined, { signal });
const root = mkdtempSync("/private/tmp/as-rx-"),
  home = root + "/home",
  socket = root + "/runtime/rex/server.sock",
  endpoint = "unix://" + socket,
  config = root + "/init.lua";
const out = mkdtempSync(repo + "/.artifacts/rex-native-");
console.log(out);
const clean = Object.fromEntries(
  Object.entries(process.env).filter(([k]) => !/^REX_|^GIT_/.test(k)),
);
const appenv = {
  ...clean,
  HOME: home,
  CFFIXED_USER_HOME: home,
  ZDOTDIR: home,
  TMPDIR: root,
  XDG_RUNTIME_DIR: root + "/runtime",
  XDG_CONFIG_HOME: root + "/config",
  XDG_DATA_HOME: root + "/data",
  XDG_STATE_HOME: root + "/state-home",
  XDG_CACHE_HOME: root + "/cache",
};
const env = {
  ...appenv,
  HOME: homedir(),
  CFFIXED_USER_HOME: homedir(),
  REX_SERVER: endpoint,
  REX_CONFIG: config,
  PATH: root + ":" + clean.PATH,
};
const run = (bin, ...args) =>
  execFileSync(bin, args, {
    env,
    cwd: root,
    encoding: "utf8",
    timeout: 60000,
  }).trim();
const rex = (...args) =>
  run("rex", "--autostart=false", "-S", endpoint, ...args);
const json = (...args) => JSON.parse(rex(...args, "--json"));
const cli = (...args) => run(root + "/agent-sandbox", ...args);
const bridge = [
  "--bridge-socket",
  homedir() + "/Library/Application Support/Peekaboo/bridge.sock",
  "--json",
];
const peek = (...args) =>
  JSON.parse(
    execFileSync("peekaboo", [...args, ...bridge], {
      encoding: "utf8",
      timeout: 15000,
      maxBuffer: 4e6,
    }),
  ).data;
const wait = async (fn, msg) => {
  for (let i = 0; i < 100; i++) {
    const v = fn();
    if (v) return v;
    await delay(160);
  }
  throw Error(msg);
};
let server, app, session, record;
const name = "demo-" + root.slice(-6).toLowerCase();
const guest = () => {
  const g = smokeGuest(name);
  if (g) assert.equal(g.labels["dev.agent-container.rex-server"], endpoint);
  return g;
};
try {
  const perms = peek("permissions", "status");
  assert(
    perms.source === "bridge" &&
      perms.permissions.every((p) => !p.isRequired || p.isGranted),
    "Check Peekaboo Bridge permissions",
  );
  mkdirSync(home);
  mkdirSync(root + "/runtime/rex", { recursive: true });
  writeFileSync(
    root + "/agent-sandbox",
    "#!/bin/sh\nexec " +
      quote(process.execPath) +
      " " +
      quote(repo + "/packages/cli/src/sandbox.ts") +
      ' "$@"\n',
    { mode: 0o700 },
  );
  cli("register", "rex");
  assert(existsSync(config));
  server = spawn(
    "rex",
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
      root + "/state",
    ],
    { env, cwd: root, stdio: "ignore" },
  );
  await wait(() => existsSync(socket), "socket");
  const id = json("whoami");
  assert(supportsRexControl(id.rex_version));
  assert.equal(id.pid, server.pid);
  assert.equal(id.endpoint, endpoint);
  console.log(id.rex_version, endpoint);
  session = rex(
    "new",
    "Sandbox demo",
    "--cwd",
    home,
    "--shell=none",
    "--",
    "/bin/sh",
    "-c",
    'export BASH_SILENCE_DEPRECATION_WARNING=1 PS1="demo $ " HOME="' +
      home +
      '"; exec /bin/bash --noprofile --norc -i',
  );
  const focus = () => {
    const view = JSON.parse(
      rex(
        "api",
        "call",
        "session.view",
        JSON.stringify({ session_id: session }),
      ),
    );
    return view.windows.find((w) => w.window_id === view.active_window_id)
      ?.focused_block_id;
  };
  const original = focus();
  assert(original);
  const bin = copyCaptureApp(
    "/Applications/Rex.app",
    root + "/Rex Demo.app",
    "org.agent-sandbox.capture." + root.slice(-6),
  );
  writeFileSync(
    root + "/app.sb",
    '(version 1)\n(allow default)\n(deny network-outbound)\n(allow network-outbound (remote unix-socket (subpath "' +
      root +
      '")))\n(deny process-exec (literal "/bin/launchctl"))\n(deny file-write* (subpath "' +
      homedir() +
      '"))\n',
  );
  app = spawn(
    "/usr/bin/sandbox-exec",
    [
      "-f",
      root + "/app.sb",
      bin,
      "-NSQuitAlwaysKeepsWindows",
      "NO",
      "-ApplePersistenceIgnoreState",
      "YES",
      "-rex.client.remoteControl",
      "YES",
    ],
    { cwd: root, env: appenv, stdio: "ignore" },
  );
  const client = await wait(
    () =>
      json("client", "ls").clients.find(
        (c) =>
          c.principal?.pid === app.pid && (c.info?.kind ?? c.kind) === "app",
      ),
    "private app connection",
  );
  const pid = String(app.pid),
    win = () => {
      const l = peek("window", "list", "--pid", pid);
      assert.equal(l.target_application_info.pid, app.pid);
      const ws = l.windows.filter(
        (w) =>
          w.is_on_screen && (!w.subrole || w.subrole === "AXStandardWindow"),
      );
      assert(ws.length <= 1);
      return ws[0];
    };
  await delay(1500);
  const w = await wait(win, "visible window");
  const actions = rex("-C", client.client_id, "actions");
  assert(actions.includes("session.select"));
  rex("-C", client.client_id, "do", "session.select", "session_id=" + session);
  await delay(700);
  for (const s of json("ls").sessions)
    if (s.label === "Onboarding" && s.session_id !== session)
      rex("kill", s.session_id);
  const block = json(
    "do",
    "-s",
    session,
    "-b",
    original,
    "--origin",
    "palette",
    "open_agent_sandbox",
  ).block;
  assert(block);
  const t = ["-s", session, "-b", block],
    screen = () => rex("capture", ...t, "--trim", "--format", "text");
  const press = (...keys) =>
    rex("send-key", ...t, "--action", "press", ...keys);
  const shown = async (s) => {
    try {
      await wait(() => screen().includes(s), s);
    } catch (e) {
      console.log(screen(), json("ls"));
      throw e;
    }
    console.log(s);
  };
  const highlight = async (s) => {
    for (let i = 0; i < 10; i++) {
      if (screen().includes("› " + s)) return;
      press("down");
      await delay(110);
    }
    throw Error(s);
  };
  const select = async (s) => {
    await highlight(s);
    await delay(400);
    press("enter");
  };

  await delay(900);

  await shown("Launch a sandbox");
  assert.equal(focus(), block);
  const current = win();
  assert.equal(current.window_id, w.window_id);
  const index = current.window_index ?? current.index;
  assert(Number.isInteger(index));
  record = spawn(
    "peekaboo",
    [
      "capture",
      "live",
      "--mode",
      "window",
      "--pid",
      pid,
      "--window-index",
      String(index),
      "--capture-engine",
      "modern",
      "--duration",
      "45s",
      "--idle-fps",
      "5",
      "--active-fps",
      "5",
      "--threshold",
      "0",
      "--path",
      root + "/frames",
      ...bridge,
    ],
    { stdio: ["ignore", "pipe", "inherit"] },
  );
  let report = "";
  record.stdout.setEncoding("utf8").on("data", (chunk) => {
    report += chunk;
  });
  const frames = () =>
    existsSync(root + "/frames")
      ? readdirSync(root + "/frames")
          .filter((f) => /^keep-\d+\.png$/.test(f))
          .sort()
      : [];
  await wait(() => frames().length >= 3, "recording frames");
  let lastFrame = 0;
  const size = pngSize(root + "/frames/" + frames()[0]);
  const still = (s) => {
    const files = frames();
    assert(files.length > lastFrame, "Recording stopped early");
    lastFrame = files.length;
    const f = files.at(-2);
    const file = out + "/" + s + ".png";
    copyFileSync(root + "/frames/" + f, file);
    assert.deepEqual(pngSize(file), size);
  };
  still("01-menu");
  await delay(1900);
  assert.equal(record.exitCode, null);
  await select("Launch a sandbox");
  await shown("Launch Agent Sandbox: Program");
  await highlight("Shell");
  await delay(1300);
  press("enter");
  await shown("Launch Shell");
  await select("Checkout");
  await shown("None");
  await select("None");
  await shown("Launch Shell");
  await select("Sandbox name");
  await delay(300);
  press("ctrl+a", "ctrl+k", ...name, "enter");
  await shown("Launch sandbox");
  await highlight("Launch sandbox");
  await delay(1100);
  still("02-launch");
  await delay(1200);
  press("enter");
  await shown("Sandbox ready");
  const g = guest();
  assert.equal(g.state, "running");
  assert.equal(g.labels["dev.agent-container.rex-login"], "Guest only");
  assert.equal(g.labels["dev.agent-container.nested-containers"], undefined);
  assert.equal(g.labels["dev.agent-container.checkout"], "/workspace");
  await delay(1300);
  await select("Stop a running sandbox");
  await shown("Stop Agent Sandbox");
  await select(name);
  await shown("Stop " + name + "?");
  await highlight("Stop sandbox");
  await delay(1100);
  still("03-stop");
  await delay(1000);
  press("enter");
  await shown("Stopped sandbox " + name);
  assert.equal(guest().state, "stopped");
  await delay(950);
  await select("Start a stopped sandbox");
  await shown("Start Agent Sandbox");
  await select(name);
  await shown("Started sandbox " + name);
  assert.equal(guest().state, "running");
  await delay(1100);
  still("04-restarted");
  await delay(1000);
  press("esc");
  await wait(() => focus() === original, "focus");
  console.log("Focus restored");
  rex(
    "send-key",
    "-s",
    session,
    "-b",
    original,
    "--action",
    "press",
    ..."echo",
    "space",
    ..."ready",
    "enter",
  );
  await delay(2000);
  still("05-terminal");
  if (record.exitCode === null && record.signalCode === null)
    await once(record, "close", { signal });
  if (record.exitCode !== 0) {
    const failure = report && JSON.parse(report).error;
    throw new Error(
      failure?.message || "Peekaboo failed to record the demo window.",
    );
  }
  const { scope, stats } = JSON.parse(
    readFileSync(root + "/frames/metadata.json", "utf8"),
  );
  assert.equal(scope.windowId, w.window_id);
  assert.equal(scope.applicationIdentifier, "PID:" + pid);
  const movie = out + "/native.mp4";
  execFileSync(ffmpeg, [
    "-v",
    "error",
    "-framerate",
    String(stats.sampledFps),
    "-i",
    root + "/frames/keep-%04d.png",
    "-frames:v",
    String(lastFrame),
    "-vf",
    "pad=ceil(iw/2)*2:ceil(ih/2)*2",
    "-c:v",
    "libx264",
    "-crf",
    "14",
    "-pix_fmt",
    "yuv420p",
    "-movflags",
    "+faststart",
    movie,
  ]);
  const [width, height] = size;
  verifyMovie(movie, width + (width % 2), height + (height % 2));
  console.log(movie);
} finally {
  if (record?.exitCode === null) record.kill();
  app?.kill();
  try {
    if (session) {
      if (guest()) cli("delete", "--name", name, "--json");
      assert(!guest());
      for (const item of json("ls").sessions) rex("kill", item.session_id);
      assert.equal(json("ls").sessions.length, 0);
    }
  } finally {
    server?.kill();
    await sleep(600);
    rmSync(root, { recursive: true, force: true });
  }
}
