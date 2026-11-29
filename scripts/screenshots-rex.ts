import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { parseArgs } from "node:util";
import { ROOT } from "./build-os.ts";
import { bundledRexBinary } from "./rex.ts";

const { values } = parseArgs({
  options: {
    client: { type: "string" },
    window: { type: "string", default: "0" },
  },
});
assert.ok(
  values.client,
  "Pass --client with the Rex desktop client in the macOS test login.",
);
assert.match(values.window, /^\d+$/, "Window must be a macOS window ID.");
const client = values.client;
const { error: pathError } = spawnSync("rex", ["version"], { stdio: "ignore" });
const binary =
  (pathError as NodeJS.ErrnoException | undefined)?.code === "ENOENT"
    ? bundledRexBinary()
    : "rex";
const env = Object.fromEntries(
  Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")),
);
const run = (command: string, ...args: string[]) =>
  execFileSync(command, args, {
    env,
    encoding: "utf8",
    timeout: 45_000,
    stdio: ["ignore", "pipe", "inherit"],
  });
const { endpoint } = JSON.parse(
  run(binary, "--autostart=false", "whoami", "--json"),
);
assert.match(endpoint, /^unix:\/\/\//, "Select a local Rex server.");
const rex = (...args: string[]) =>
  run(binary, "--autostart=false", "-S", endpoint, ...args);
const actions = JSON.parse(rex("-C", client, "actions", "--json")).actions as {
  name: string;
}[];
assert.ok(
  actions.some(({ name }) => name === "client.palette.toggle"),
  "Target the Rex macOS app.",
);
const configured = JSON.parse(rex("actions", "--json")).actions as {
  name: string;
}[];
for (const verb of ["launch", "stop", "start"])
  assert.ok(
    configured.some(({ name }) => name === `agent_sandbox_${verb}`),
    "Install the Agent Sandbox Rex palette in the test login.",
  );

type Guest = {
  configuration: { id: string; labels: Record<string, string> };
  status: { state: string };
};
const root = realpathSync(mkdtempSync("/tmp/agent-sandbox-rex-ui-"));
const work = join(root, "demo-project");
const name = `demo-project-${randomUUID().slice(0, 8)}`;
const output = join(ROOT, ".artifacts", "screenshots", "rex");
const driver = join(root, "screenshot-window");
let windowId = values.window;
const ui = (...args: string[]) => run(driver, windowId, ...args);
const visibleText = (): string[] => JSON.parse(ui("inspect"));
const guest = () =>
  (
    JSON.parse(run("container", "ls", "--all", "--format", "json")) as Guest[]
  ).find(
    ({ configuration }) =>
      configuration.id === name &&
      configuration.labels?.["dev.agent-container.checkout"] === work &&
      configuration.labels?.["dev.agent-container.rex-server"] === endpoint,
  );
const normalize = (line: string) => line.trim().replaceAll("…", "...");
async function waitFor(
  description: string,
  ready: () => boolean,
  timeout = 15_000,
) {
  const deadline = Date.now() + timeout;
  while (!ready()) {
    if (Date.now() >= deadline)
      throw new Error(`Timed out waiting for ${description}`);
    await setTimeout(250);
  }
}
function hasText(lines: string[], expected: string): boolean {
  return lines.some((line) => normalize(line).includes(normalize(expected)));
}
const waitForText = (text: string) =>
  waitFor(text, () => hasText(visibleText(), text));
async function choose(text: string) {
  await waitFor(text, () =>
    visibleText().some((line) => normalize(line) === normalize(text)),
  );
  ui("click", text);
}
async function palette(verb: string) {
  rex("-C", client, "do", "client.palette.toggle");
  ui("type", `${verb} Agent Sandbox`);
  await choose(`${verb} Agent Sandbox…`);
}
async function capture(scene: string, ...expected: string[]) {
  await waitFor(
    `${scene} screen`,
    () => {
      const lines = visibleText();
      return expected.every((text) => hasText(lines, text));
    },
    45_000,
  );
  const pending = join(root, `${scene}.png`);
  const lines: string[] = JSON.parse(ui("shot", pending));
  assert.ok(
    expected.every((text) => hasText(lines, text)),
    `Rex changed before capturing ${scene}`,
  );
  copyFileSync(pending, join(output, `${scene}.png`));
}
async function dismiss(title: string) {
  await choose("Done");
  await waitFor(
    "the confirmation to close",
    () => !hasText(visibleText(), title),
  );
}

let fixture: string | undefined;
let confirmedLaunch = false;
try {
  mkdirSync(work);
  mkdirSync(output, { recursive: true });
  run("git", "init", "-q", work);
  run(
    "xcrun",
    "swiftc",
    "-parse-as-library",
    join(ROOT, "scripts", "screenshot-window.swift"),
    "-o",
    driver,
  );
  windowId = ui("ready").trim();
  const marker = "Agent Sandbox visual test fixture";
  fixture = JSON.parse(
    rex(
      "new",
      "Demo project fixture",
      "--cwd",
      work,
      "--shell=none",
      "--json",
      "--",
      "/bin/sh",
      "-c",
      `printf '%s\\n' '${marker}'; exec /bin/sleep 600`,
    ),
  ).session_id;
  assert.ok(fixture);
  rex("-C", client, "do", "session.select", `session_id=${fixture}`);
  await waitForText(marker);
  await palette("Launch");
  await capture(
    "checkout",
    "Use current checkout",
    "Enter checkout path",
    "Load projects",
  );
  await choose("Use current checkout");
  await choose("Shell");
  await waitForText("Sandbox name");
  ui("type", name);
  ui("return");
  await choose(`Launch ${name}`);
  confirmedLaunch = true;
  await waitFor(
    "the new sandbox",
    () => guest()?.status.state === "running",
    45_000,
  );
  await capture("launch", `Created sandbox ${name}`);
  await dismiss(`Created sandbox ${name}`);

  await palette("Stop");
  await choose(name);
  await choose("Stop sandbox");
  await waitFor(
    "the stopped sandbox",
    () => guest()?.status.state === "stopped",
    45_000,
  );
  await capture("stop", `Stopped sandbox ${name}`);
  await dismiss(`Stopped sandbox ${name}`);

  await palette("Start");
  await choose(name);
  await waitFor(
    "the restarted sandbox",
    () => guest()?.status.state === "running",
    45_000,
  );
  await capture("start", `Started sandbox ${name}`);
  await dismiss(`Started sandbox ${name}`);
  console.log(`Rex screenshots saved to ${output}`);
} finally {
  try {
    if (confirmedLaunch && guest())
      run(
        process.execPath,
        join(ROOT, "scripts", "sandbox.ts"),
        "delete",
        "--name",
        name,
      );
  } finally {
    try {
      if (fixture) rex("kill", fixture);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
}
