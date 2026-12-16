import assert from "node:assert/strict";
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { parseArgs } from "node:util";
import { quote } from "../../scripts/process.ts";
import { CLI_ENTRY, ROOT } from "../cli/src/paths.ts";

const { values } = parseArgs({ options: { "auth-only": { type: "boolean" } } });

type AppStatus = { errors: string[]; overlays: string[] };
type Guest = {
  configuration: { id: string; labels: Record<string, string> };
  status: { state: string };
};

const app = execFileSync("/usr/bin/which", ["herdr-app"], {
  encoding: "utf8",
}).trim();
const hc = execFileSync("/usr/bin/which", ["hc"], { encoding: "utf8" }).trim();
const root = realpathSync(mkdtempSync("/tmp/agent-sandbox-ui-"));
const output = join(ROOT, ".artifacts", "screenshots", "herdr");
const appHome = join(root, "app");
const home = join(root, "home");
const bin = join(root, "bin");
const work = join(home, "demo-project");
const name = `demo-project-${randomUUID().slice(0, 8)}`;
const errorFile = join(appHome, "data", "screenshot-error");
const env = Object.fromEntries(
  Object.entries(process.env).filter(
    ([key]) =>
      !["HC_", "HERDR_", "GIT_"].some((prefix) => key.startsWith(prefix)),
  ),
);
Object.assign(env, {
  HOME: home,
  PATH: `${bin}:${process.env.PATH}`,
  ZDOTDIR: join(root, "shell"),
  XDG_CONFIG_HOME: join(root, "config"),
  XDG_DATA_HOME: join(root, "data"),
  XDG_STATE_HOME: join(root, "state"),
  XDG_RUNTIME_DIR: join(root, "run"),
  HERDR_APP_HOME: appHome,
  HC_SESSION: "screenshots",
  HC_SOCKET: join(root, "run", "hc.sock"),
});
const run = (command: string, ...args: string[]) =>
  execFileSync(command, args, {
    cwd: root,
    env,
    encoding: "utf8",
    timeout: 45_000,
    stdio: ["ignore", "pipe", "pipe"],
  });
const status = (): AppStatus => JSON.parse(run(app, "status"));
const guest = () =>
  (
    JSON.parse(
      execFileSync("container", ["ls", "--all", "--format", "json"], {
        encoding: "utf8",
        timeout: 15_000,
      }),
    ) as Guest[]
  ).find(
    (entry) =>
      entry.configuration.id === name &&
      entry.configuration.labels?.["dev.agent-container.checkout"] === work,
  );
async function waitFor(
  description: string,
  ready: () => boolean,
  timeout = 15_000,
) {
  const deadline = Date.now() + timeout;
  while (!ready()) {
    if (existsSync(errorFile)) throw new Error(readFileSync(errorFile, "utf8"));
    if (Date.now() >= deadline)
      throw new Error(`Timed out waiting for ${description}`);
    await setTimeout(150);
  }
}
const capture = (name: string) => run(app, "shot", join(output, `${name}.png`));
const assertApp = () => assert.deepEqual(status().errors, []);
let child: ChildProcess | undefined;
let launched = false;
try {
  for (const dir of [
    work,
    bin,
    output,
    join(appHome, "data"),
    join(root, "run"),
    join(root, "shell"),
  ])
    mkdirSync(dir, { recursive: true });
  run("git", "init", "-q", work);
  writeFileSync(join(work, "README.md"), "# Demo project\n");
  writeFileSync(join(appHome, "data", "screenshot-name"), name);
  writeFileSync(
    join(appHome, "settings.json"),
    JSON.stringify({ core: hc, telemetry: false }),
  );
  writeFileSync(
    join(appHome, "shared.json"),
    JSON.stringify({ "frame.welcomed": "skipped" }),
  );
  writeFileSync(
    join(appHome, "window.json"),
    JSON.stringify({ state: "windowed", bounds: [0, 0, 1040, 840] }),
  );
  const version = run(app, "--version").trim().split(" ").at(-1);
  writeFileSync(
    join(appHome, "update-notes.json"),
    JSON.stringify({ last_run: version, presented: [version] }),
  );
  writeFileSync(
    join(root, "shell", ".zshenv"),
    `export PATH=${quote(env.PATH!)}\n`,
  );
  writeFileSync(
    join(bin, "agent-sandbox"),
    `#!/bin/sh\nexport HOME=${quote(homedir())} HC_SESSION=${quote(env.HC_SESSION!)} HC_SOCKET=${quote(env.HC_SOCKET!)}\nif [ "$1" = run ]; then set -- "$@" ${quote(`--home=${home}`)} ${quote(`--development-root=${ROOT}`)}; fi\nexec ${quote(process.execPath)} ${quote(CLI_ENTRY)} "$@"\n`,
    { mode: 0o700 },
  );
  for (const operation of ["", "-stop", "-start"]) {
    const dir = join(appHome, "mods", `agent-sandbox${operation}`);
    const source = join(import.meta.dirname, operation.slice(1) || "launch");
    mkdirSync(dir, { recursive: true });
    copyFileSync(join(source, "mod.json"), join(dir, "mod.json"));
    copyFileSync(join(source, "main.js"), join(dir, "view.js"));
    if (operation)
      copyFileSync(
        join(import.meta.dirname, "launch", "main.js"),
        join(dir, "launcher.js"),
      );
    copyFileSync(
      join(import.meta.dirname, "fixtures", "screenshots.js"),
      join(dir, "fixture.js"),
    );
    writeFileSync(
      join(dir, "main.js"),
      'import Launcher from "./view.js";\nimport withScreenshotCommands from "./fixture.js";\nexport default withScreenshotCommands(Launcher);\n',
    );
    run(app, "check", dir);
  }
  child = spawn(app, [], {
    cwd: root,
    env,
    stdio: ["ignore", "ignore", "inherit"],
  });
  await once(child, "spawn");
  await waitFor("the isolated Herdr window", () => {
    if (child?.exitCode !== null)
      throw new Error("Herdr exited before opening its test window");
    try {
      return Array.isArray(status().errors);
    } catch {
      return false;
    }
  });
  assertApp();
  run(
    app,
    "do",
    "space.new",
    JSON.stringify({
      name: "Demo project",
      folder: work,
      argv: ["/bin/sleep", "600"],
    }),
  );
  const scenes = values["auth-only"]
    ? ([
        ["antigravity", "agent-sandbox", null],
        ["claude-login", "agent-sandbox", null],
      ] as const)
    : ([
        ["checkout", "agent-sandbox", null],
        ["launch", "agent-sandbox", "running"],
        ["stop", "agent-sandbox-stop", "stopped"],
        ["start", "agent-sandbox-start", "running"],
      ] as const);
  for (const [scene, mod, target] of scenes) {
    if (!status().overlays.includes(mod))
      run(app, "do", "mod.open", JSON.stringify({ name: mod }));
    await waitFor(mod, () => status().overlays.includes(mod));
    if (scene === "launch") launched = true;
    run(app, "do", `${mod}.${scene}`);
    if (target) {
      await waitFor(
        `${scene} confirmation`,
        () =>
          guest()?.status.state === target && !status().overlays.includes(mod),
        45_000,
      );
    } else {
      await waitFor(`${scene} view`, () =>
        existsSync(join(appHome, "data", `screenshot-ready-${scene}`)),
      );
    }
    await setTimeout(250);
    assertApp();
    capture(scene);
  }
  console.log(`Herdr screenshots saved to ${output}`);
} finally {
  try {
    const entry = launched ? guest() : undefined;
    if (entry)
      run(
        join(bin, "agent-sandbox"),
        "delete",
        "--name",
        entry.configuration.id,
      );
  } finally {
    if (child?.pid && child.exitCode === null && child.signalCode === null) {
      const exited = once(child, "exit");
      child.kill();
      await exited;
    }
    if (existsSync(env.HC_SOCKET!)) run(hc, "server", "stop");
    rmSync(root, { recursive: true, force: true });
  }
}
