import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import { quote, run } from "../../../scripts/process.ts";
import { defaultImage } from "./build-os.ts";
import { CLI_ENTRY, ROOT } from "./paths.ts";
import { ensureRootlessPodman, hasPodmanImage, runEngine } from "./runtime.ts";
import { DEV_FIXTURE_LABEL } from "./sandbox.ts";

const { values } = parseArgs({ options: { cli: { type: "string" } } });
const binary = values.cli ?? process.execPath;
const prefix = values.cli ? [] : [CLI_ENTRY];

ensureRootlessPodman();
const image = defaultImage("base");
const root = realpathSync(mkdtempSync(join(tmpdir(), "agent-podman-smoke-")));
const name = `as-podman-${randomUUID().slice(0, 12)}`;
const foreign = `${name}-foreign`;
const ephemeral = `${name}-ephemeral`;
const repository = join(root, "repo");
const checkout = join(root, "linked");
const home = join(root, "guest-home");
const writable = join(root, "writable");
const readable = join(root, "readable");
for (const key of Object.keys(process.env))
  if (key.startsWith("GIT_")) delete process.env[key];
process.env.GIT_CONFIG_GLOBAL = "/dev/null";
process.env.GIT_CONFIG_NOSYSTEM = "1";
const env: NodeJS.ProcessEnv = {
  ...process.env,
  CONTAINER_HOST: "unix:///no-agent-sandbox-remote.sock",
};
const podman = (...args: string[]) => runEngine("podman", args).trim();

function cli([command, ...args]: string[], failure?: RegExp) {
  const result = spawnSync(binary, [...prefix, command, "--json", ...args], {
    cwd: root,
    env,
    encoding: "utf8",
    timeout: 180_000,
  });
  assert.ifError(result.error);
  assert.equal(result.status === 0, !failure, result.stdout + result.stderr);
  const output = JSON.parse(result.stdout);
  assert.equal(output.ok, !failure);
  if (failure) assert.match(output.error.message + result.stderr, failure);
  return output.data;
}

const named = (command: string, ...args: string[]) =>
  cli([command, "--name", name, ...args]);
const guest = (script: string, ...args: string[]) =>
  named("shell", "--exec", "sh", "-ec", script, "fixture", ...args);
const git = (...args: string[]) =>
  run("git", ["-C", repository, ...args]).trim();
function state(target: string) {
  const guests: { name: string; state: string }[] = cli(["status"]).sandboxes;
  return guests.find((item) => item.name === target)?.state;
}
function terminal(label: string) {
  const items: { name: string; address: string }[] =
    named("terminals").terminals;
  return items.find((item) => item.name === label)?.address;
}

async function attach(id: string) {
  const args = [binary, ...prefix, "attach", "--name", name, "--terminal", id];
  const command = args.map(quote).join(" ");
  const child = spawn("script", ["-qec", command, "/dev/null"], {
    cwd: root,
    env,
    timeout: 15_000,
    stdio: ["pipe", "pipe", "inherit"],
  });
  const closed = once(child, "close");
  let output = "";
  let sent = false;
  for await (const chunk of child.stdout) {
    output += chunk;
    if (!sent && output.includes("ready-for-input")) {
      child.stdin.write("attached-through-pty\n");
      sent = true;
    }
  }
  assert.equal((await closed)[0], 0, output);
  assert.match(output, /terminal-finished/);
}

async function publishFixture(): Promise<number> {
  const app =
    'require("node:http").createServer((_, res) => res.end(process.cwd())).listen(8080, "0.0.0.0")';
  for (let attempt = 1; ; attempt++) {
    const server = createServer().listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    assert.ok(address && typeof address === "object");
    const { port } = address;
    await server[Symbol.asyncDispose]();
    try {
      cli([
        "run",
        "--name",
        ephemeral,
        "--rm",
        "--development-root",
        root,
        "--no-nested-containers",
        "--volume",
        `${writable}:/mount-rw:rw`,
        "--volume",
        `${readable}:/mount-ro:ro`,
        "--publish",
        `${port}:8080`,
        "--detach",
        "--exec",
        "node",
        "-e",
        app,
      ]);
      return port;
    } catch (error) {
      // Another process may bind the port before Podman does.
      if (
        attempt >= 3 ||
        !/address already in use|port is already allocated/i.test(String(error))
      )
        throw error;
    }
  }
}

let foreignID: string | undefined;
try {
  if (!hasPodmanImage(image)) cli(["build", "--profile", "base"]);
  mkdirSync(repository);
  mkdirSync(writable, { mode: 0o700 });
  mkdirSync(readable, { mode: 0o700 });
  writeFileSync(join(writable, "host-file"), "host\n", { mode: 0o600 });
  writeFileSync(join(readable, "host-file"), "read only\n", { mode: 0o600 });
  mkdirSync(join(home, ".codex"), { recursive: true });
  writeFileSync(join(home, ".codex", "auth.json"), '{"fixture":true}\n', {
    mode: 0o600,
  });
  writeFileSync(join(home, ".codex", "private"), "host only");
  git("init", "-q");
  git("config", "user.name", "Sandbox Fixture");
  git("config", "user.email", "sandbox-fixture@example.invalid");
  git("commit", "--allow-empty", "-qm", "Seed linked worktree");
  git("worktree", "add", "-qb", "smoke-linked", checkout);
  writeFileSync(
    join(checkout, "mise.toml"),
    '[tools]\njq = "1.8.2"\npnpm = "12.25.1"\n\n[tool_config]\nlocked = true\n',
  );
  const toolLocks = readFileSync(join(ROOT, "mise.lock"), "utf8")
    .split(/(?=^\[\[tools\.)/m)
    .filter((section) => /^\[\[tools\.(jq|pnpm)\]\]/.test(section));
  assert.equal(toolLocks.length, 2);
  writeFileSync(
    join(checkout, "mise.lock"),
    `lockfile_version = 4\n\n${toolLocks.join("")}`,
  );
  writeFileSync(join(root, "unshared"), "host only");

  env.https_proxy = "http://127.0.0.1:9";
  const mounts = [
    "--development-root",
    root,
    "--home",
    home,
    "--mount-git",
    checkout,
    "--mount-codex-auth",
  ];
  named("run", ...mounts, "--exec", "sh", "-ec", 'test -z "${https_proxy+x}"');
  delete env.https_proxy;
  foreignID = podman("create", "--pull=never", "--name", foreign, image);
  assert.equal(state(foreign), undefined);
  for (const command of ["start", "stop", "delete", "shell", "terminals"]) {
    const args = [command, "--name", foreign];
    if (command === "start" || command === "shell") args.push("--detach");
    cli(args, /not owned by this launcher/);
  }
  cli(["run", "--name", foreign, "--exec", "true"], /already in use/);
  const identity = podman(
    "container",
    "inspect",
    "--format",
    "{{.Id}} {{.State.Status}}",
    foreign,
  );
  assert.equal(identity, `${foreignID} created`);

  guest(
    `test "$PWD" = "$2"
test "$(git branch --show-current)" = smoke-linked
test "$(id -u)" = 1000
test "$(id -g)" = 1000
test "$(stat -c %u:%g "$PWD")" = 1000:1000
test ! -e "$1"
test -x /usr/local/bin/mise
grep -q fixture "$CODEX_HOME/auth.json"
test ! -e "$CODEX_HOME/private"
if (echo x >> "$CODEX_HOME/auth.json"); then exit 1; fi
touch "$CODEX_HOME/guest-file"
printf "guest\\n" > owned
git add owned
git commit -qm "Write from guest"`,
    join(root, "unshared"),
    checkout,
  );
  const verifyTools = `for tool in jq pnpm; do
  case "$(mise which "$tool")" in
    "$HOME"/.local/share/mise/installs/"$tool"/*) ;;
    *) exit 1 ;;
  esac
done
test "$(mise exec -- jq --version)" = jq-1.8.2
test "$(mise exec -- pnpm --version)" = 12.25.1`;
  guest("mise trust ./mise.toml && mise install --locked");
  guest(verifyTools);
  assert.equal(git("show", "smoke-linked:owned"), "guest");
  const index = git("rev-parse", "--path-format=absolute", "--git-common-dir");
  for (const path of [
    join(checkout, "owned"),
    join(index, "worktrees", "linked", "index"),
  ]) {
    const { uid, gid } = statSync(path);
    assert.equal(uid, process.getuid!(), path);
    assert.equal(gid, process.getgid!(), path);
  }
  assert.equal(
    readFileSync(join(home, ".codex", "auth.json"), "utf8"),
    '{"fixture":true}\n',
  );

  const command =
    'echo ready-for-input; read -r line; echo "$line" > terminal-input; echo terminal-finished';
  const { terminal: address } = named(
    "shell",
    "--detach",
    "--terminal",
    "round-trip",
    "--exec",
    "sh",
    "-ec",
    command,
  );
  assert.ok(address);
  assert.equal(terminal("round-trip"), address);
  await attach(address);
  assert.equal(
    readFileSync(join(checkout, "terminal-input"), "utf8"),
    "attached-through-pty\n",
  );
  named("stop");
  assert.equal(state(name), "stopped");
  cli(["terminals", "--name", name], /not running|running containers/);
  named("start", "--detach", "--terminal", "restarted");
  assert.equal(state(name), "running");
  assert.ok(terminal("restarted"));
  guest(verifyTools);
  guest('test -f "$CODEX_HOME/guest-file"');
  named("delete");
  assert.equal(state(name), undefined);

  const port = await publishFixture();
  assert.equal(podman("port", ephemeral, "8080"), `127.0.0.1:${port}`);
  const url = `http://127.0.0.1:${port}`;
  let response: Response | undefined;
  for (let attempt = 0; attempt < 40 && !response; attempt++) {
    response = await fetch(url, { signal: AbortSignal.timeout(500) }).catch(
      () => undefined,
    );
    if (!response) await delay(250);
  }
  assert.equal(await response?.text(), "/workspace");
  cli([
    "shell",
    "--name",
    ephemeral,
    "--exec",
    "sh",
    "-ec",
    `test "$(stat -c %u:%g /mount-rw/host-file /mount-ro/host-file | sort -u)" = 1000:1000
test "$(cat /mount-ro/host-file)" = "read only"
if touch /mount-ro/guest-file; then exit 1; fi
printf "guest\\n" >> /mount-rw/host-file
touch /mount-rw/guest-file
mkdir -p "$PNPM_HOME"
touch "$PNPM_HOME/guest-file"`,
  ]);
  assert.equal(
    readFileSync(join(writable, "host-file"), "utf8"),
    "host\nguest\n",
  );
  for (const path of [writable, readable, join(writable, "guest-file")]) {
    const { uid, gid } = statSync(path);
    assert.equal(uid, process.getuid!(), path);
    assert.equal(gid, process.getgid!(), path);
  }
  cli(["stop", "--name", ephemeral]);
  assert.equal(state(ephemeral), undefined, "--rm guest survived stop");
  await assert.rejects(fetch(url, { signal: AbortSignal.timeout(1000) }));
  console.log(
    `Verified rootless Podman lifecycle, mounts (host ${process.getuid!()}:${process.getgid!()} to guest 1000:1000), guest Mise, pnpm home, hc attach and loopback TCP`,
  );
} finally {
  try {
    const ids = podman(
      "ps",
      "--all",
      "--no-trunc",
      "--quiet",
      "--filter",
      `label=${DEV_FIXTURE_LABEL}=${root}`,
    );
    for (const id of [foreignID, ...ids.split("\n")].filter(Boolean))
      podman("rm", "--ignore", "--force", id!);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
