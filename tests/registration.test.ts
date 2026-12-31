import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { ROOT } from "../packages/cli/src/paths.ts";

const version = JSON.parse(
  readFileSync(join(ROOT, "package.json"), "utf8"),
).version;
const versionName = version.split(".").join("_");
const moduleName = `agent_sandbox_control_${versionName}`;
const actionName = `agent_sandbox_${versionName}`;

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
      `#!/bin/sh
printf '%s %s\\n' "${program}" "$*" >> "$COMMAND_LOG"
if [ "$1" = --autostart=false ] && [ "$FIXTURE_OFFLINE" = 1 ]; then
  echo 'Error: no Rex server is running at /fixture/rex.sock, and autostart is disabled' >&2
  exit 4
fi
[ "$FAIL_CHECK" != 1 ] || exit 1
case "$*" in
  'config check '*)
    module=$(sed -n 's/.*module = "\\([^"]*\\)".*/\\1/p' "$3")
    action=$(sed -n 's/^require("\\([^"]*\\)").*/\\1/p' "$3")
    sed -n 's/.*setup("\\([0-9a-f]*\\)").*/\\1/p' "$(dirname "$3")/$action.lua" > "$COMMAND_LOG.next"
    printf '{"plugins":[{"name":"agent-sandbox-control","module":"%s","enabled":true}],"actions":[{"name":"open_agent_sandbox","source":"%s.lua:1"}]}\\n' "$module" "$action"
    ;;
  *'whoami --json')
    printf '{"endpoint":"unix:///fixture/rex.sock","rex_version":"%s","principal":{"kind":"peer","uid":%s}}\\n' "$FIXTURE_REX_VERSION" "$(id -u)" ;;
  *'config reload --json')
    if [ "$FIXTURE_STALE_PLUGIN" != 1 ]; then
      cp "$COMMAND_LOG.next" "$COMMAND_LOG.loaded"
    fi
    printf '{}\\n' ;;
  *'actions --json')
    build=$(cat "$COMMAND_LOG.loaded" 2>/dev/null || true)
    printf '{"actions":[{"name":"open_agent_sandbox","description":"Open Agent Sandbox (build %s)"}]}\\n' "$build" ;;
  *'block types --json')
    build=$(cat "$COMMAND_LOG.loaded" 2>/dev/null || true)
    printf '{"creators":[{"plugin":"agent-sandbox-control","flavors":[{"flavor":"dev.agent-sandbox.control","description":"Manage Agent Sandbox (build %s)"}]}]}\\n' "$build" ;;
esac
`,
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
    FIXTURE_REX_VERSION: "1.1.0-preview.4",
  };
  const entry = pathToFileURL(join(ROOT, "packages/cli/src/register.ts")).href;
  const register = (name: string, override = {}) =>
    spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "--eval",
        `import { registerIntegration } from ${JSON.stringify(entry)}; console.log((await registerIntegration(${JSON.stringify(name)})).message);`,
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
    writeFileSync(
      config,
      original +
        '-- agent-sandbox:start\ndofile("/old/packages/rex/palette.lua")("launcher", "rex")\n-- agent-sandbox:end\n',
    );
    const first = f.register("rex");
    assert.equal(first.status, 0, first.stderr);
    const registered = readFileSync(config, "utf8");
    assert.ok(registered.startsWith(original));
    assert.ok(!registered.includes("palette.lua"));
    const module = registered.match(/module = "([^"]+)"/)?.[1];
    assert.equal(module, moduleName);
    assert.ok(registered.includes(`require("${actionName}").setup{}`));
    assert.ok(!registered.includes(f.root));
    assert.ok(
      readFileSync(join(config, "..", module + ".lua"), "utf8").includes(
        join(f.bin, "agent-sandbox"),
      ),
    );
    assert.equal(registered.match(/-- agent-sandbox:start/g)?.length, 1);
    const calls = readFileSync(f.log, "utf8");
    assert.match(calls, /rex config check .*\.lua/);
    assert.match(
      calls,
      /rex --autostart=false -S unix:\/\/\/fixture\/rex.sock config reload/,
    );
    const second = f.register("rex");
    assert.equal(second.status, 0, second.stderr);
    assert.match(second.stdout, /already loaded/);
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
    assert.ok(!existsSync(join(f.root, `${moduleName}.lua`)));
    assert.ok(
      !readdirSync(f.root).some((name) => name.includes("agent_sandbox_stage")),
    );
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

test("Rex registration retries reload when the old plugin survives the first attempt", () => {
  const f = fixture();
  try {
    writeFileSync(`${f.log}.loaded`, "old-build\n");
    const first = f.register("rex", { FIXTURE_STALE_PLUGIN: "1" });
    assert.notEqual(first.status, 0);
    assert.match(first.stderr, /updated block plugin did not become available/);

    const retry = f.register("rex");
    assert.equal(retry.status, 0, retry.stderr);
    assert.match(retry.stdout, /Reloaded Rex and verified/);
    assert.equal(
      readFileSync(f.log, "utf8").match(/config reload --json/g)?.length,
      2,
    );
  } finally {
    f.cleanup();
  }
});

test("registering while Rex is stopped succeeds and persists configuration for next start", () => {
  const f = fixture();
  try {
    const result = f.register("rex", { FIXTURE_OFFLINE: "1" });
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

test("an older running Rex server blocks installation before working files change", () => {
  const f = fixture();
  try {
    const dir = join(f.root, "config/rex");
    const config = join(dir, "init.lua");
    mkdirSync(dir, { recursive: true });
    writeFileSync(config, "-- original\n");
    const result = f.register("rex", { FIXTURE_REX_VERSION: "1.0.1" });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /requires Rex Server 1\.1/);
    assert.equal(readFileSync(config, "utf8"), "-- original\n");
    assert.deepEqual(readdirSync(dir), ["init.lua"]);
    assert.ok(!readFileSync(f.log, "utf8").includes("config reload"));
  } finally {
    f.cleanup();
  }
});

test("Rex registration migrates its hash-named stanza through a config symlink", () => {
  const f = fixture();
  try {
    const entryDir = join(f.root, "links");
    const config = join(entryDir, "init.lua");
    const target = join(f.root, "settings.lua");
    mkdirSync(entryDir);
    symlinkSync(target, config);
    writeFileSync(
      target,
      '-- prefs\r\n-- agent-sandbox:start\r\nrex.plugin({ name = "agent-sandbox-control", module = "agent_sandbox_control_1234567890abcdef" })\r\ndofile("/former/packages/rex/control-action.lua")\r\n-- agent-sandbox:end\r\n-- later settings\r\n',
    );
    chmodSync(target, 0o640);
    const result = f.register("rex", { REX_CONFIG: config });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Reload skipped/);
    assert.ok(lstatSync(config).isSymbolicLink());
    assert.equal(lstatSync(target).mode & 0o777, 0o640);
    assert.equal(
      readFileSync(target, "utf8"),
      `-- prefs\r\n-- agent-sandbox:start\r\nrequire("${actionName}").setup{}\r\nrex.plugin({ name = "agent-sandbox-control", module = "${moduleName}" })\r\n-- agent-sandbox:end\r\n-- later settings\r\n`,
    );
    assert.ok(existsSync(join(entryDir, `${actionName}.lua`)));
    assert.ok(existsSync(join(entryDir, `${moduleName}.lua`)));
    assert.ok(!existsSync(join(f.root, `${moduleName}.lua`)));
    assert.ok(!readFileSync(f.log, "utf8").includes("config reload"));
  } finally {
    f.cleanup();
  }
});

test("Rex registration preserves a conflicting user-owned module and symlink", () => {
  const f = fixture();
  try {
    const config = join(f.root, "init.lua");
    const action = join(f.root, `${actionName}.lua`);
    const block = join(f.root, `${moduleName}.lua`);
    const user = "return {}\n";
    writeFileSync(action, user);
    const attempt = () => f.register("rex", { REX_CONFIG: config });
    const collision = attempt();
    assert.notEqual(collision.status, 0);
    assert.match(collision.stderr, /user-owned Rex file/);
    assert.equal(readFileSync(action, "utf8"), user);
    assert.ok(!existsSync(block));
    assert.ok(!existsSync(config));
    const saved = join(f.root, "user-module.lua");
    renameSync(action, saved);
    symlinkSync(saved, block);
    const linked = attempt();
    assert.notEqual(linked.status, 0);
    assert.match(linked.stderr, /non-file/);
    assert.ok(lstatSync(block).isSymbolicLink());
    assert.equal(readFileSync(saved, "utf8"), user);
    assert.ok(!existsSync(action));
  } finally {
    f.cleanup();
  }
});

test("alternate Rex configurations cannot replace files beside the default config", () => {
  const f = fixture();
  try {
    const dir = join(f.root, "config/rex");
    const primary = join(dir, "init.lua");
    mkdirSync(dir, { recursive: true });
    writeFileSync(primary, "-- user settings\n");
    const alternate = join(dir, "alternate.lua");
    const shared = f.register("rex", { REX_CONFIG: alternate });
    assert.notEqual(shared.status, 0);
    assert.match(shared.stderr, /separate directory/);
    const alias = join(f.root, "alias.lua");
    symlinkSync(primary, alias);
    const linked = f.register("rex", { REX_CONFIG: alias });
    assert.notEqual(linked.status, 0);
    assert.equal(readFileSync(primary, "utf8"), "-- user settings\n");
    assert.deepEqual(readdirSync(dir), ["init.lua"]);
    assert.ok(lstatSync(alias).isSymbolicLink());
  } finally {
    f.cleanup();
  }
});

test("a dangling default Rex link allows a different alternate config and protects its target", () => {
  const f = fixture();
  try {
    const dir = join(f.root, "config/rex");
    const primary = join(dir, "init.lua");
    const target = join(f.root, "dotfiles/settings.lua");
    const alternate = join(f.root, "alternate/init.lua");
    mkdirSync(dir, { recursive: true });
    symlinkSync("../../dotfiles/settings.lua", primary);

    const unrelated = f.register("rex", { REX_CONFIG: alternate });
    assert.equal(unrelated.status, 0, unrelated.stderr);
    assert.ok(existsSync(alternate));
    assert.match(unrelated.stdout, /Reload skipped/);

    const overwrite = f.register("rex", { REX_CONFIG: target });
    assert.notEqual(overwrite.status, 0);
    assert.match(overwrite.stderr, /separate directory/);
    assert.ok(lstatSync(primary).isSymbolicLink());
    assert.ok(!existsSync(target));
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
    const previousConfig = readFileSync(config, "utf8");
    const modulePath = join(f.root, moduleName + ".lua");
    chmodSync(modulePath, 0o640);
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
    assert.equal(updatedConfig, previousConfig);
    assert.ok(updatedConfig.startsWith(original));
    assert.equal(updatedConfig.match(/-- agent-sandbox:start/g)?.length, 1);
    const module = updatedConfig.match(/module = "([^"]+)"/)?.[1];
    assert.equal(module, moduleName);
    assert.equal(lstatSync(modulePath).mode & 0o777, 0o640);
    assert.ok(
      readFileSync(join(f.root, module + ".lua"), "utf8").includes(
        join(updatedBin, "agent-sandbox"),
      ),
    );
    assert.ok(
      readFileSync(mod, "utf8").includes(join(updatedBin, "agent-sandbox")),
    );
    assert.ok(!readFileSync(f.log, "utf8").includes("config reload"));
  } finally {
    f.cleanup();
  }
});
