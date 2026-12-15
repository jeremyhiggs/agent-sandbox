import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  accessSync,
  constants,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { executable } from "../../scripts/process.ts";
import {
  developmentArgs,
  requireSmokeHost,
  requireSmokeImage,
  smokeGuest,
} from "../../scripts/smoke-preflight.ts";
import { CLI_ENTRY } from "../cli/src/paths.ts";

type Space = {
  id: string;
  active: boolean;
  tabs: { id: string; active: boolean; terminals: unknown[] }[];
};
function selection(value: { spaces: Space[] }) {
  const space = value.spaces.find((space) => space.active);
  return [space?.id, space?.tabs.find((tab) => tab.active)?.id];
}

requireSmokeHost();
const bundle = "/Applications/Herdr.app";
const app = join(bundle, "Contents/MacOS/Herdr");
let hc: string;
try {
  if (process.platform === "darwin") accessSync(app, constants.X_OK);
  hc = executable("hc");
} catch (cause) {
  throw new Error(
    "Install Herdr.app in /Applications and put the Herdr Core CLI (hc) on PATH.",
    { cause },
  );
}
requireSmokeImage();

// macOS limits Unix socket paths, so keep the fixture under /tmp.
const root = realpathSync(mkdtempSync("/tmp/sandbox-herdr-"));
const home = join(root, "home");
const work = join(root, "work");
const appHome = join(root, "app");
const appSocket = join(appHome, "herdr-app.sock");
const runtime = join(root, "run");
const socket = join(runtime, "hc.sock");
const name = `as-app-smoke-${process.pid}`;
const overrides = {
  HERDR_APP_HOME: appHome,
  HC_SESSION: "sandbox-smoke",
  HC_SOCKET: socket,
  XDG_CONFIG_HOME: join(root, "config"),
  XDG_STATE_HOME: join(root, "state"),
  // Rootless Podman needs the host image store and runtime directory.
  ...(process.platform === "darwin"
    ? {
        XDG_DATA_HOME: join(root, "data"),
        XDG_RUNTIME_DIR: runtime,
      }
    : {}),
  ZDOTDIR: root,
};
const env = Object.fromEntries(
  Object.entries(process.env).filter(
    ([key]) => !/^(HC_|HERDR_|GIT_)/.test(key),
  ),
);
Object.assign(env, overrides);
const options = { env, encoding: "utf8", timeout: 5_000 } as const;
const herdr = (...args: string[]) => execFileSync(app, args, options);
const snapshot = (): { spaces: Space[] } => JSON.parse(herdr("ls"));
const cli = (args: string[]) =>
  execFileSync(process.execPath, [CLI_ENTRY, ...developmentArgs(args)], {
    ...options,
    timeout: 60_000,
    stdio: "inherit",
  });
let created = false;
async function until<T>(
  find: (value: { spaces: Space[] }) => T | undefined | false,
): Promise<T> {
  for (let attempt = 0; attempt < 50; attempt++) {
    const result = find(snapshot());
    if (result) return result;
    await setTimeout(100);
  }
  throw new Error("Herdr adoption did not complete within five seconds");
}
try {
  mkdirSync(home);
  mkdirSync(work);
  mkdirSync(appHome);
  mkdirSync(runtime, { mode: 0o700 });
  execFileSync("git", ["init", "-q", work], options);
  writeFileSync(
    join(appHome, "settings.json"),
    JSON.stringify({ core: hc, telemetry: false }),
  );
  writeFileSync(
    join(appHome, "shared.json"),
    JSON.stringify({ "frame.welcomed": "skipped" }),
  );
  execFileSync(hc, ["server", "start"], options);
  if (process.platform === "linux")
    assert.ok(
      existsSync(
        join(
          overrides.XDG_STATE_HOME,
          "herdr-core",
          overrides.HC_SESSION,
          "core.json",
        ),
      ),
    );
  assert.equal(smokeGuest(name), undefined);
  let before;
  if (process.platform === "darwin") {
    const launch = spawnSync(
      "/usr/bin/open",
      [
        "-g",
        "-j",
        "-n",
        "-a",
        bundle,
        ...Object.entries(overrides).flatMap(([key, value]) => [
          "--env",
          `${key}=${value}`,
        ]),
      ],
      options,
    );
    if (launch.status !== 0)
      throw new Error(
        [
          "Could not open the isolated Herdr app. Run this test from a logged-in macOS desktop session.",
          launch.stderr?.trim(),
        ]
          .filter(Boolean)
          .join(" "),
        { cause: launch.error },
      );
    const deadline = Date.now() + 15_000;
    while (
      spawnSync(app, ["ls"], { ...options, stdio: "ignore" }).status !== 0
    ) {
      if (Date.now() >= deadline)
        throw new Error(
          "The isolated Herdr app did not open its control socket. Check that Herdr can open in this macOS desktop session.",
        );
      await setTimeout(150);
    }
    herdr(
      "do",
      "space.new",
      JSON.stringify({
        name: "Smoke test",
        folder: work,
        argv: ["/bin/sleep", "600"],
      }),
    );
    before = await until((value) => {
      const current = selection(value);
      return current[0] && current[1] ? current : undefined;
    });
  }
  created = true;
  cli([
    "run",
    "--name",
    name,
    "--mount-git",
    work,
    "--home",
    home,
    "--herdr",
    "--detach",
    "--terminal",
    "first",
    "--exec",
    "bash",
  ]);
  const labels = smokeGuest(name)!.labels;
  if (!before) {
    const id = execFileSync(
      "podman",
      ["--remote=false", "container", "inspect", "--format", "{{.Id}}", name],
      options,
    ).trim();
    assert.match(id, /^[a-f0-9]{64}$/);
    const registration = () =>
      JSON.parse(
        execFileSync(hc, ["machine", "ls", "--json"], options),
      ).machines.find((machine: { name: string }) => machine.name === name);
    assert.ok(registration().target.includes(id));
    cli(["stop", "--name", name]);
    assert.equal(registration(), undefined);
    cli([
      "start",
      "--name",
      name,
      "--detach",
      "--terminal",
      "second",
      "--exec",
      "bash",
    ]);
    assert.ok(registration().target.includes(id));
    cli(["delete", "--name", name]);
    assert.equal(registration(), undefined);
    console.log(
      "Herdr Core registration, terminal launch, stop, restart and deletion passed",
    );
  } else {
    const space = await until((value) =>
      value.spaces.find(
        (space) =>
          space.id === name + "/" + labels["dev.agent-container.herdr-space"],
      ),
    );
    assert.deepEqual(
      selection(snapshot()),
      before,
      "Creation changed the selected session",
    );
    const tab = space.tabs.find((tab) => tab.terminals.length);
    assert.ok(tab);
    const count = tab.terminals.length;
    cli([
      "shell",
      "--name",
      name,
      "--herdr-space",
      space.id,
      "--herdr-tab",
      tab.id,
      "--detach",
      "--terminal",
      "second",
      "--exec",
      "bash",
    ]);
    await until(
      (value) =>
        (value.spaces
          .find((item) => item.id === space.id)
          ?.tabs.find((item) => item.id === tab.id)?.terminals.length ?? 0) >
        count,
    );
    assert.deepEqual(
      selection(snapshot()),
      before,
      "Joining the existing tab changed selection",
    );
    console.log(
      "Two guest terminals joined the same Herdr space/tab; selected session preserved",
    );
  }
} finally {
  try {
    if (created) {
      const guest = smokeGuest(name);
      if (guest) {
        assert.equal(
          guest.labels["dev.agent-container.checkout"],
          work,
          "Refusing to delete a sandbox from another test",
        );
        cli(["delete", "--name", name]);
      }
    }
  } finally {
    try {
      if (existsSync(appSocket)) herdr("do", "app.quit");
    } finally {
      try {
        if (existsSync(socket)) execFileSync(hc, ["server", "stop"], options);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }
  }
}
