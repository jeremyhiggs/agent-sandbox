import assert from "node:assert/strict";
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { quote } from "../../scripts/process.ts";
import {
  requireSmokeHost,
  requireSmokeImage,
} from "../../scripts/smoke-preflight.ts";
import { CLI_ENTRY, ROOT } from "../cli/src/paths.ts";
import { findRexBinary } from "./session.ts";

const { values } = parseArgs({
  options: { variant: { type: "string", default: "shell" } },
});
const variant = values.variant;
assert.ok(
  variant === "shell" || variant === "codex",
  "Use --variant shell or codex.",
);
requireSmokeHost();
requireSmokeImage(variant === "shell" ? "base" : "codex");
const installed = "/Applications/Rex.app";
const binary = findRexBinary();
const bridge = join(
  homedir(),
  "Library/Application Support/Peekaboo/bridge.sock",
);
const env = Object.fromEntries(
  Object.entries(process.env).filter(([key]) => !/^(REX_|GIT_)/.test(key)),
);
const run = (command: string, args: string[], cwd = ROOT) =>
  execFileSync(command, args, {
    cwd,
    env,
    encoding: "utf8",
    timeout: 30_000,
    stdio: ["ignore", "pipe", "inherit"],
  });
const peek = (...args: string[]) => {
  const result = JSON.parse(
    run("peekaboo", [...args, "--bridge-socket", bridge, "--json"]),
  );
  assert.ok(result.success, result.error?.message);
  return result.data;
};
const permissions = peek("permissions", "status");
assert.equal(permissions.source, "bridge");
assert.ok(
  permissions.permissions.every(
    (permission: { isRequired: boolean; isGranted: boolean }) =>
      !permission.isRequired || permission.isGranted,
  ),
  "Grant capture permissions to the signed Peekaboo Bridge.",
);
const root = realpathSync(mkdtempSync("/tmp/agent-demo-"));
const lock = `/private/tmp/multiplexer-capture-${process.getuid?.()}.lock`;
const app = join(root, "Rex Sandbox Demo.app");
const socket = join(root, "runtime/rex/server.sock");
const endpoint = pathToFileURL(socket).href.replace(/^file:/, "unix:");
const work = join(root, "sample-api");
const config = join(root, "init.lua");
const launcher = join(root, "agent-sandbox");
const recording = join(root, "live.mov");
const screenshot = join(root, "launch.png");
const interruption = new AbortController();
const sleep = (ms: number) =>
  delay(ms, undefined, { signal: interruption.signal });
const rex = (...args: string[]) =>
  run(binary, ["--autostart=false", "-S", endpoint, ...args]);
const request = (...args: string[]) => JSON.parse(rex(...args, "--json"));
const launch = (command: string, args: string[], childEnv = env) =>
  spawn(command, args, { cwd: root, env: childEnv, stdio: "inherit" });
async function waitFor<T>(
  description: string,
  probe: () => T | undefined | false,
  timeout = 20_000,
): Promise<T> {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const value = probe();
    if (value) return value;
    await sleep(250);
  }
  throw new Error(`Timed out waiting for ${description}.`);
}
async function stop(child?: ChildProcess) {
  if (!child?.pid || child.exitCode !== null || child.signalCode !== null)
    return;
  const exited = once(child, "exit");
  child.kill();
  await Promise.race([exited, delay(3000, undefined, { ref: false })]);
  if (child.exitCode === null && child.signalCode === null) {
    child.kill("SIGKILL");
    await Promise.race([exited, delay(3000, undefined, { ref: false })]);
    assert.ok(
      child.exitCode !== null || child.signalCode !== null,
      "Fixture process did not stop.",
    );
  }
}
type Window = {
  window_id: number;
  window_title: string;
  subrole?: string;
  is_on_screen: boolean;
  is_frontmost: boolean;
  bounds: { x: number; y: number; width: number; height: number };
};
type Guest = {
  configuration: { id: string; labels: Record<string, string> };
  status: { state: string };
};
const guest = () =>
  (
    JSON.parse(run("container", ["ls", "--all", "--format", "json"])) as Guest[]
  ).find(
    ({ configuration }) =>
      configuration.labels?.["dev.agent-container.checkout"] === work &&
      configuration.labels?.["dev.agent-container.rex-server"] === endpoint,
  );
let server: ChildProcess | undefined;
let desktop: ChildProcess | undefined;
let recorder: ChildProcess | undefined;
let saved = false;
let locked = false;
const interrupt = () => {
  interruption.abort();
  recorder?.kill();
};
try {
  mkdirSync(lock, { mode: 0o700 });
  locked = true;
  process.on("SIGINT", interrupt);
  process.on("SIGTERM", interrupt);
  console.log(`Demo fixture: ${root}`);
  for (const folder of [work, join(root, "home"), join(root, "runtime/rex")])
    mkdirSync(folder, { recursive: true });
  run("git", ["init", "-q"], work);
  writeFileSync(join(work, "README.md"), "# Sample API\n");
  writeFileSync(
    launcher,
    `#!/bin/sh\nif [ "$1" = run ]; then shift; set -- run ${quote(`--development-root=${ROOT}`)} "$@"; fi\nexec ${quote(process.execPath)} ${quote(CLI_ENTRY)} "$@"\n`,
    { mode: 0o700 },
  );
  writeFileSync(
    config,
    `dofile(${JSON.stringify(join(import.meta.dirname, "palette.lua"))})(${JSON.stringify(launcher)}, ${JSON.stringify(binary)})\n`,
  );
  server = launch(binary, [
    "server",
    "run",
    "--listen",
    endpoint,
    "--state-dir",
    join(root, "server-state"),
    "--config",
    config,
    "--restore=false",
    "--log-level",
    "error",
  ]);
  await once(server, "spawn");
  await waitFor("isolated Rex socket", () => existsSync(socket));
  const identity = request("whoami");
  assert.equal(identity.endpoint, endpoint);
  assert.equal(identity.pid, server.pid);
  const fixture = JSON.parse(
    rex(
      "new",
      "Sample API",
      "--json",
      "--cwd",
      work,
      "--shell=none",
      "--",
      "/bin/sh",
      "-c",
      "printf 'Sample API workspace\\n$ '; exec /bin/sleep 300",
    ),
  );
  run("/usr/bin/ditto", [installed, app]);
  const plist = join(app, "Contents/Info.plist");
  const settings = JSON.parse(
    run("/usr/bin/plutil", ["-convert", "json", "-o", "-", plist]),
  );
  for (const key of [
    "CFBundleURLTypes",
    "NSServices",
    "NSDockTilePlugIn",
    "NSUserActivityTypes",
  ])
    delete settings[key];
  settings.CFBundleIdentifier = `org.agent-sandbox.demo.${basename(root)}`;
  settings.SUEnableAutomaticChecks = false;
  writeFileSync(plist, JSON.stringify(settings));
  run("/usr/bin/plutil", ["-convert", "xml1", plist]);
  run("/usr/bin/codesign", ["--force", "--sign", "-", app]);
  const profile = join(root, "desktop.sb");
  writeFileSync(
    profile,
    `(version 1)\n(allow default)\n(deny network-outbound)\n(allow network-outbound (remote unix-socket (subpath ${JSON.stringify(root)})))\n(deny process-exec (literal "/bin/launchctl"))\n(deny file-write* (subpath ${JSON.stringify(homedir())}))\n`,
  );
  const home = join(root, "home");
  desktop = launch(
    "/usr/bin/sandbox-exec",
    [
      "-f",
      profile,
      join(app, "Contents/MacOS", settings.CFBundleExecutable),
      "-NSQuitAlwaysKeepsWindows",
      "NO",
      "-ApplePersistenceIgnoreState",
      "YES",
      "-rex.client.remoteControl",
      "YES",
    ],
    {
      PATH: env.PATH,
      LANG: "en_US.UTF-8",
      HOME: home,
      CFFIXED_USER_HOME: home,
      ZDOTDIR: home,
      TMPDIR: root,
      XDG_CONFIG_HOME: join(root, "config"),
      XDG_DATA_HOME: join(root, "data"),
      XDG_STATE_HOME: join(root, "state"),
      XDG_CACHE_HOME: join(root, "cache"),
      XDG_RUNTIME_DIR: join(root, "runtime"),
    },
  );
  await once(desktop, "spawn");
  const client = await waitFor("disposable Rex client", () =>
    request("client", "ls").clients.find(
      (entry: { principal?: { pid: number }; info?: { kind: string } }) =>
        entry.principal?.pid === desktop?.pid && entry.info?.kind === "app",
    ),
  );
  rex(
    "-C",
    client.client_id,
    "do",
    "session.select",
    `session_id=${fixture.session_id}`,
  );
  const pid = String(desktop.pid);
  const windows = (): Window[] => {
    const result = peek("window", "list", "--pid", pid);
    assert.equal(result.target_application_info?.pid, desktop?.pid);
    writeFileSync(join(root, "windows.json"), JSON.stringify(result));
    return result.windows;
  };
  const main = await waitFor("sample workspace window", () =>
    windows().find(
      (window) =>
        window.subrole === "AXStandardWindow" &&
        window.window_title?.includes("Sample API"),
    ),
  );
  peek(
    "window",
    "focus",
    "--pid",
    pid,
    "--window-id",
    String(main.window_id),
    "--verify",
    ...(main.is_on_screen ? [] : ["--space-switch"]),
  );
  const focused = await waitFor("focused demo window", () =>
    windows().find(
      (window) =>
        window.window_id === main.window_id &&
        window.is_frontmost &&
        window.is_on_screen,
    ),
  );
  const { x, y, width, height } = focused.bounds;
  const region = [
    Math.ceil(x + 8),
    Math.ceil(y + 8),
    Math.floor(width - 16),
    Math.floor(height - 16),
  ];
  const [rx, ry, rw, rh] = region as [number, number, number, number];
  const target = (window: Window) => [
    "--pid",
    pid,
    "--window-id",
    String(window.window_id),
  ];
  const pickerWindow = () =>
    windows().find(
      (window) =>
        window.window_id !== main.window_id &&
        window.is_on_screen &&
        window.bounds.x >= rx &&
        window.bounds.y >= ry &&
        window.bounds.x + window.bounds.width <= rx + rw &&
        window.bounds.y + window.bounds.height <= ry + rh,
    );
  const picker = () => waitFor("palette inside recording", pickerWindow);
  const waitForMenu = (expected: RegExp) =>
    waitFor("updated launch palette", () => {
      const dialog = pickerWindow();
      if (!dialog) return false;
      try {
        const state = peek("see", ...target(dialog), "--ocr", "--fresh");
        return expected.test(JSON.stringify(state.ui_elements)) && dialog;
      } catch {
        // The prior picker may close before Rex draws the next one.
        return false;
      }
    });
  async function select(text: string, expected: RegExp) {
    console.log(`Choose ${text}`);
    const dialog = await picker();
    peek(
      "type",
      text,
      ...target(dialog),
      "--accept-dispatched",
      "--clear",
      "--foreground",
      "--delay",
      "80ms",
    );
    await sleep(500);
    assert.match(
      JSON.stringify(
        peek("see", ...target(dialog), "--ocr", "--fresh").ui_elements,
      ),
      expected,
    );
    peek("press", "return", ...target(dialog), "--foreground");
    await sleep(700);
  }
  recorder = launch("/usr/sbin/screencapture", [
    "-v",
    "-V60",
    `-R${region.join(",")}`,
    "-x",
    recording,
  ]);
  const complete = once(recorder, "exit");
  void complete.catch(() => {});
  await once(recorder, "spawn");
  const started = Date.now();
  await sleep(1800);
  assert.equal(recorder.exitCode, null, "Screen recording failed to start.");
  rex("-C", client.client_id, "do", "client.palette.toggle");
  await select("Launch Agent Sandbox", /Launch Agent Sandbox/i);
  await select(
    variant === "shell" ? "Shell" : "Codex",
    new RegExp(`"label":"${variant}"`, "i"),
  );
  const expectedMenu =
    variant === "codex"
      ? /(?=.*Launch with current checkout)(?=.*Disable host login in agent)/s
      : /Launch with current checkout/;
  const launchMenu = await waitForMenu(expectedMenu);
  const menu = peek(
    "see",
    ...target(launchMenu),
    "--ocr",
    "--fresh",
    "--retina",
    "--path",
    screenshot,
  );
  assert.match(JSON.stringify(menu.ui_elements), expectedMenu);
  if (variant === "codex") {
    // Show the default without transferring a real host login during capture.
    assert.match(
      JSON.stringify(menu.ui_elements),
      /Disable host login in agent/i,
    );
    await select(
      "Disable host login in agent",
      /"label":"Disable host login in agent"/,
    );
    await waitForMenu(/Enable host login in agent/i);
  }
  await select(
    "Launch with current checkout",
    /"label":"Launch with current checkout"/,
  );
  const container = await waitFor(
    "running sandbox",
    () => {
      const entry = guest();
      return entry?.status.state === "running" && entry;
    },
    30_000,
  );
  const session =
    container.configuration.labels["dev.agent-container.rex-session"];
  assert.ok(session);
  const block = await waitFor("sandbox terminal", () => {
    const id = rex(
      "block",
      "ls",
      "-s",
      session,
      "--quiet",
      "--short=false",
    ).trim();
    return /^block:[a-z0-9-]+$/.test(id) && id;
  });
  await waitFor("new Rex session", () =>
    windows().some(
      (window) =>
        window.is_on_screen &&
        window.window_title?.includes(container.configuration.id),
    ),
  );
  if (variant === "shell") {
    await sleep(1000);
    rex("send", "-s", session, "-b", block, "--", "uname -s; cat README.md");
    rex("send-key", "-s", session, "-b", block, "enter");
    await waitFor("Linux and mounted sample checkout", () => {
      const text = rex("capture", "-b", block, "--trim");
      return text.includes("Linux") && text.includes("# Sample API");
    });
  } else {
    await waitFor("Codex login screen", () =>
      /sign in|log in|login/i.test(rex("capture", "-b", block, "--trim")),
    );
  }
  await sleep(2600);
  const elapsed = (Date.now() - started) / 1000;
  assert.ok(elapsed < 60, "The demo exceeded the recording time.");
  const [code] = await complete;
  assert.equal(code, 0);
  interruption.signal.throwIfAborted();
  // The recording may include an overlapping window. Keep it outside Git for review.
  const review = mkdtempSync("/tmp/agent-demo-review-");
  const output = join(
    review,
    variant === "shell" ? "rex-sandbox-demo.mp4" : "rex-sandbox-codex.mp4",
  );
  run("ffmpeg", [
    "-loglevel",
    "error",
    "-nostdin",
    "-y",
    "-ss",
    "1",
    "-i",
    recording,
    "-t",
    (elapsed - 1).toFixed(2),
    "-vf",
    variant === "shell"
      ? "fps=30,crop=trunc(iw/2)*2:trunc(min(ih\\,iw*0.66)/2)*2:0:0,scale=1280:-2"
      : "fps=30,scale=1280:-2",
    "-c:v",
    "libx264",
    "-pix_fmt",
    "yuv420p",
    "-movflags",
    "+faststart",
    "-an",
    output,
  ]);
  copyFileSync(screenshot, join(review, `rex-sandbox-${variant}.png`));
  saved = true;
  console.log(
    `Review the full video and screenshot before copying to docs/images: ${review}`,
  );
} finally {
  try {
    await stop(recorder);
  } finally {
    try {
      const sandbox = guest();
      if (sandbox)
        run(process.execPath, [
          CLI_ENTRY,
          "delete",
          "--name",
          sandbox.configuration.id,
        ]);
    } finally {
      try {
        await stop(desktop);
      } finally {
        try {
          await stop(server);
        } finally {
          process.removeListener("SIGINT", interrupt);
          process.removeListener("SIGTERM", interrupt);
          if (locked) rmSync(lock, { recursive: true, force: true });
          if (saved) rmSync(root, { recursive: true, force: true });
          else console.error(`Inspect the failed capture at ${root}.`);
        }
      }
    }
  }
}
