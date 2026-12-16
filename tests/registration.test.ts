import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { ROOT } from "../packages/cli/src/paths.ts";

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "agent-sandbox-register-"));
  const bin = join(root, "bin");
  const log = join(root, "commands");
  mkdirSync(bin);
  writeFileSync(join(bin, "agent-sandbox"), "#!/bin/sh\nexit 0\n", {
    mode: 0o755,
  });
  for (const program of ["rex", "herdr-app"])
    writeFileSync(
      join(bin, program),
      `#!/bin/sh\nprintf '%s %s\\n' \"${program}\" \"$*\" >> \"$COMMAND_LOG\"\nif [ \"$1\" = --autostart=false ] && [ \"$REX_OFFLINE\" = 1 ]; then echo 'Error: no Rex server is running at /fixture/rex.sock, and autostart is disabled' >&2; exit 4; fi\n[ \"$FAIL_CHECK\" != 1 ]\n`,
      { mode: 0o755 },
    );
  const env = {
    ...process.env,
    HOME: root,
    XDG_CONFIG_HOME: join(root, "config"),
    HERDR_APP_HOME: join(root, "herdr"),
    REX_CONFIG: "",
    PATH: `${bin}:/usr/bin:/bin`,
    COMMAND_LOG: log,
    FAIL_CHECK: "0",
  };
  const entry = pathToFileURL(join(ROOT, "packages/cli/src/register.ts")).href;
  const register = (name: string, override = {}) =>
    spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "--eval",
        `import { registerIntegration } from ${JSON.stringify(entry)}; console.log(registerIntegration(${JSON.stringify(name)}).message);`,
      ],
      { cwd: root, env: { ...env, ...override }, encoding: "utf8" },
    );
  return {
    root,
    bin,
    log,
    register,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

test("explicit Rex registration preserves configuration, checks the candidate, and reloads", () => {
  const f = fixture();
  try {
    const config = join(f.root, "config", "rex", "init.lua");
    mkdirSync(join(config, ".."), { recursive: true });
    const original = "-- existing user preferences\n";
    writeFileSync(config, original);
    const first = f.register("rex");
    assert.equal(first.status, 0, first.stderr);
    const registered = readFileSync(config, "utf8");
    assert.ok(registered.startsWith(original));
    assert.ok(registered.includes("packages/rex/palette.lua"));
    assert.ok(registered.includes(join(f.bin, "agent-sandbox")));
    assert.equal(registered.match(/-- agent-sandbox:start/g)?.length, 1);
    const calls = readFileSync(f.log, "utf8");
    assert.match(calls, /rex config check .*\.lua/);
    assert.match(calls, /rex --autostart=false config reload/);
    const second = f.register("rex");
    assert.equal(second.status, 0, second.stderr);
    assert.equal(readFileSync(config, "utf8"), registered);
  } finally {
    f.cleanup();
  }
});

test("Rex validation failure or ambiguous marker leaves existing configuration unchanged", () => {
  const f = fixture();
  try {
    const config = join(f.root, "isolated.lua");
    const original = "-- existing\n";
    writeFileSync(config, original);
    const failure = f.register("rex", { REX_CONFIG: config, FAIL_CHECK: "1" });
    assert.notEqual(failure.status, 0);
    assert.match(failure.stderr, /Rex configuration check failed/);
    assert.equal(readFileSync(config, "utf8"), original);
    writeFileSync(config, "-- agent-sandbox:start\n-- unrelated\n");
    const invalid = f.register("rex", { REX_CONFIG: config });
    assert.notEqual(invalid.status, 0);
    assert.match(invalid.stderr, /registration markers/);
    assert.equal(
      readFileSync(config, "utf8"),
      "-- agent-sandbox:start\n-- unrelated\n",
    );
  } finally {
    f.cleanup();
  }
});

test("registering while Rex is stopped succeeds and persists configuration for next start", () => {
  const f = fixture();
  try {
    const result = f.register("rex", { REX_OFFLINE: "1" });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /next start/);
    assert.match(
      readFileSync(join(f.root, "config", "rex", "init.lua"), "utf8"),
      /agent-sandbox:start/,
    );
  } finally {
    f.cleanup();
  }
});

test("explicit Herdr registration writes only its three checked mods and is repeatable", () => {
  const f = fixture();
  try {
    const mods = join(f.root, "herdr", "mods");
    const unrelated = join(mods, "other-tool");
    mkdirSync(unrelated, { recursive: true });
    writeFileSync(join(unrelated, "main.js"), "unrelated config\n");
    const first = f.register("herdr");
    assert.equal(first.status, 0, first.stderr);
    const main = readFileSync(join(mods, "agent-sandbox", "main.js"), "utf8");
    assert.ok(main.includes(join(f.bin, "agent-sandbox")));
    for (const operation of ["start", "stop"]) {
      const dir = join(mods, `agent-sandbox-${operation}`);
      assert.equal(readFileSync(join(dir, "launcher.js"), "utf8"), main);
      assert.ok(existsSync(join(dir, "mod.json")));
    }
    assert.equal(
      readFileSync(join(unrelated, "main.js"), "utf8"),
      "unrelated config\n",
    );
    assert.equal(
      readFileSync(f.log, "utf8").match(/herdr-app check /g)?.length,
      3,
    );
    assert.ok(!existsSync(join(f.root, "config", "rex", "init.lua")));
    const second = f.register("herdr");
    assert.equal(second.status, 0, second.stderr);
    assert.equal(
      readFileSync(join(mods, "agent-sandbox", "main.js"), "utf8"),
      main,
    );
  } finally {
    f.cleanup();
  }
});

test("Herdr refuses an unowned mod directory and failed validation installs no mods", () => {
  const f = fixture();
  try {
    const mods = join(f.root, "herdr", "mods");
    const failure = f.register("herdr", { FAIL_CHECK: "1" });
    assert.notEqual(failure.status, 0);
    assert.match(failure.stderr, /Herdr mod check failed/);
    assert.ok(!existsSync(join(mods, "agent-sandbox")));
    const occupied = join(mods, "agent-sandbox-stop");
    mkdirSync(occupied, { recursive: true });
    writeFileSync(join(occupied, "main.js"), "other code\n");
    const collision = f.register("herdr");
    assert.notEqual(collision.status, 0);
    assert.match(collision.stderr, /unowned Herdr mod/);
    assert.equal(
      readFileSync(join(occupied, "main.js"), "utf8"),
      "other code\n",
    );
    assert.ok(!existsSync(join(mods, "agent-sandbox")));
  } finally {
    f.cleanup();
  }
});

test("re-registration selects the matching launcher and leaves unrelated config intact", () => {
  const f = fixture();
  try {
    const config = join(f.root, "isolated.lua");
    const mod = join(f.root, "herdr", "mods", "agent-sandbox", "main.js");
    const updatedBin = join(f.root, "updated version $&");
    mkdirSync(updatedBin);
    writeFileSync(join(updatedBin, "agent-sandbox"), "#!/bin/sh\nexit 0\n", {
      mode: 0o755,
    });
    const original = "-- my settings\n";
    writeFileSync(config, original);
    const rex = f.register("rex", { REX_CONFIG: config });
    assert.equal(rex.status, 0, rex.stderr);
    const herdr = f.register("herdr");
    assert.equal(herdr.status, 0, herdr.stderr);
    for (const name of ["rex", "herdr"]) {
      const result = f.register(name, {
        REX_CONFIG: config,
        PATH: `${updatedBin}:${f.bin}:/usr/bin:/bin`,
      });
      assert.equal(result.status, 0, result.stderr);
    }
    const updatedConfig = readFileSync(config, "utf8");
    assert.ok(updatedConfig.startsWith(original));
    assert.equal(updatedConfig.match(/-- agent-sandbox:start/g)?.length, 1);
    assert.ok(updatedConfig.includes(join(updatedBin, "agent-sandbox")));
    assert.ok(
      readFileSync(mod, "utf8").includes(join(updatedBin, "agent-sandbox")),
    );
    assert.ok(!readFileSync(f.log, "utf8").includes("config reload"));
  } finally {
    f.cleanup();
  }
});
