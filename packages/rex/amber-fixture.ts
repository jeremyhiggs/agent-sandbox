import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  copyFileSync,
  cpSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { isAbsolute, join } from "node:path";
import { pathToFileURL } from "node:url";
import { dist, name, version } from "../../scripts/package-target.ts";
import { executable, quote } from "../../scripts/process.ts";
import { ROOT } from "../cli/src/paths.ts";
import { findRexBinary, rexControlFlavor } from "./session.ts";

export function amberFixture(root: string, env: NodeJS.ProcessEnv) {
  const { AMBER_LUA, AMBER_BIN } = env;
  assert.ok(
    AMBER_LUA && isAbsolute(AMBER_LUA),
    "Set AMBER_LUA to Amber's absolute amber.lua path",
  );
  assert.ok(
    AMBER_BIN && isAbsolute(AMBER_BIN),
    "Set AMBER_BIN to the absolute Amber executable path",
  );
  const fixture = join(root, "upstream");
  const versionTag = `v${version}`;
  const mismatchTag = "v99.0.0";
  const compatibleTag = `${versionTag}-fixture`;
  const plugin = "fixture/agent-sandbox";
  const pluginId = `${plugin}@packages/rex`;
  const addons = join(root, "plugins");
  const checkout = join(addons, `${plugin}--packages-rex`);
  const config = join(root, "init.lua");
  const launcher = join(root, name, "agent-sandbox");
  const lockfile = join(root, "amber-lock.json");
  const override = join(root, "override");
  const restricted = join(root, "restricted");
  for (const key of Object.keys(env))
    if (key.startsWith("GIT_")) delete env[key];
  Object.assign(env, {
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_ALLOW_PROTOCOL: "file",
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: `url.${pathToFileURL(fixture).href}.insteadOf`,
    GIT_CONFIG_VALUE_0: `https://github.com/${plugin}.git`,
  });
  const options = { env, encoding: "utf8", timeout: 30_000 } as const;
  const git = (dir: string, ...args: string[]) =>
    execFileSync("git", ["-C", dir, ...args], options).trim();
  const amber = (...args: string[]) => execFileSync(AMBER_BIN, args, options);
  cpSync(join(ROOT, "packages/rex/lua"), join(fixture, "packages/rex/lua"), {
    recursive: true,
  });
  copyFileSync(join(ROOT, "package.json"), join(fixture, "package.json"));
  git(fixture, "init", "-q");
  const tag = (tagName: string) => {
    git(fixture, "add", ".");
    git(
      fixture,
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=fixture@example.invalid",
      "commit",
      "-qm",
      tagName,
    );
    git(fixture, "tag", tagName);
  };
  tag(versionTag);
  const manifest = join(fixture, "package.json");
  writeFileSync(
    manifest,
    JSON.stringify({
      name: "agent-sandbox",
      version: mismatchTag.slice(1),
    }),
  );
  tag(mismatchTag);
  copyFileSync(join(ROOT, "package.json"), manifest);
  const upgraded = "Amber revision fixture";
  for (const [file, title] of [
    ["control-action.lua", "Open Agent Sandbox"],
    ["control.lua", "Manage Agent Sandbox"],
  ]) {
    const path = join(fixture, "packages/rex/lua/agent_sandbox", file);
    const original = readFileSync(path, "utf8");
    const next = original.replace(
      `description = "${title}`,
      `description = "${upgraded}`,
    );
    assert.notEqual(next, original);
    writeFileSync(path, next);
  }
  tag(compatibleTag);
  execFileSync("tar", ["-xzf", join(dist, `${name}.tar.gz`), "-C", root]);
  symlinkSync(launcher, join(root, "agent-sandbox"));
  mkdirSync(restricted);
  for (const command of ["git", "test"])
    symlinkSync(executable(command), join(restricted, command));
  writeFileSync(
    join(root, "block.lua"),
    'error("Generic block module was loaded")\n',
  );
  const fixtureAction =
    'rex.action({ name = "fixture", title = "Fixture", run = function() end })';
  writeFileSync(config, `${fixtureAction}\n`);
  execFileSync(launcher, ["register", "rex"], options);
  const standaloneConfig = readFileSync(config, "utf8");
  const kept = standaloneConfig
    .replace(/^-- agent-sandbox:start\n[\s\S]*?^-- agent-sandbox:end$/m, "")
    .trimEnd();
  assert.notEqual(standaloneConfig.trimEnd(), kept);
  assert.equal(kept, fixtureAction);
  const standaloneModules = () =>
    readdirSync(root).filter((file) => file.startsWith("agent_sandbox_"));
  const generatedModules = standaloneModules();
  assert.equal(generatedModules.length, 2);
  type ConfigOptions = { launcher?: string; pin?: string; localPath?: string };
  const configSource = ({
    launcher,
    pin = versionTag,
    localPath,
  }: ConfigOptions) => {
    const q = JSON.stringify;
    return `
${kept}
dofile(${q(AMBER_LUA)}).setup({
  cli = ${q(AMBER_BIN)},
  root = ${q(addons)},
  lockfile = ${q(lockfile)},
  auto_update = false,
  plugins = {{
    ${q(plugin)},
    ${localPath ? `path = ${q(localPath)}` : `version = ${q(pin)}`},
    subdir = "packages/rex",
    main = "agent_sandbox",
    ${launcher ? `opts = { launcher = ${q(launcher)} },` : ""}
  }},
})
`;
  };
  let expectedConfig = "";
  const writeConfig = (configOptions: ConfigOptions) => {
    expectedConfig = configSource(configOptions);
    writeFileSync(config, expectedConfig);
  };
  writeConfig({ launcher: override });
  return {
    launcher,
    async install(
      rex: (...args: string[]) => string,
      waitFor: (description: string, ready: () => boolean) => Promise<void>,
    ) {
      const assertUnchanged = () =>
        assert.equal(readFileSync(config, "utf8"), expectedConfig);
      const assertCheckout = (pin: string) =>
        assert.equal(
          git(checkout, "rev-parse", "HEAD"),
          git(fixture, "rev-parse", pin),
        );
      const applyConfig = (next: ConfigOptions) => {
        writeConfig(next);
        rex("config", "reload");
        if (next.pin) {
          amber("update", pluginId, "--plain");
          assertCheckout(next.pin);
        }
        assertUnchanged();
      };
      amber("install", "--plain");
      assertUnchanged();
      assertCheckout(versionTag);
      const instance = () =>
        JSON.parse(rex("server", "status", "--json")).instance_id;
      const server = instance();
      const actions = (): { name: string; description: string }[] =>
        JSON.parse(rex("actions", "--json")).actions;
      const pluginState = () => {
        const entry = JSON.parse(amber("list", "--json")).find(
          (item: { name: string }) => item.name === pluginId,
        );
        assert.ok(entry);
        return JSON.stringify(entry);
      };
      const missing = () => {
        const names = actions().map(({ name }) => name);
        assert.ok(names.includes("fixture"));
        assert.ok(!names.includes("open_agent_sandbox"));
      };
      missing();
      assert.match(pluginState(), /server PATH or set opts.launcher/);

      writeFileSync(override, "#!/bin/sh\nexec /bin/sleep 10\n", {
        mode: 0o700,
      });
      rex("config", "reload");
      missing();
      assert.match(pluginState(), /launcher timed out/);

      writeFileSync(override, "#!/bin/sh\nprintf 'not JSON\\n'\nexit 1\n");
      rex("config", "reload");
      missing();
      assert.match(pluginState(), /launcher could not report its package/);

      const imageVersions = join(
        root,
        name,
        "packages/cli/image/versions.json",
      );
      const backup = `${imageVersions}.saved`;
      renameSync(imageVersions, backup);
      try {
        applyConfig({ launcher });
        missing();
        assert.match(
          pluginState(),
          /Missing release file: packages\/cli\/image\/versions.json/,
        );
      } finally {
        renameSync(backup, imageVersions);
      }

      const alternate = join(root, "local-check.lua");
      const writeLocalCheck = (localLauncher: string) =>
        writeFileSync(
          alternate,
          `local log = rex.log
rex.log = function(level, message)
  if level == "error" then error(message, 0) end
  log(level, message)
end
${configSource({ launcher: localLauncher, localPath: checkout })}`,
        );
      writeLocalCheck(launcher);
      const check = (path: string | undefined) =>
        spawnSync(
          findRexBinary(),
          ["--autostart=false", "config", "check", alternate, "--json"],
          { ...options, env: { ...env, PATH: path, REX_CONFIG: alternate } },
        );
      const withoutRex = check(restricted);
      assert.equal(withoutRex.status, 1);
      assert.match(withoutRex.stdout, /could not find the Rex CLI/);
      assert.deepEqual(JSON.parse(withoutRex.stdout).plugins, []);
      const withRex = check(env.PATH);
      assert.equal(withRex.status, 0, withRex.stderr);
      assert.ok(
        JSON.parse(withRex.stdout).plugins.some(
          (entry: { module_file: string }) =>
            entry.module_file ===
            join(checkout, "packages/rex/lua/agent_sandbox/block.lua"),
        ),
      );
      writeFileSync(
        alternate,
        'rex.plugin({name="collision-fixture",module="block"})\n',
      );
      const collision = check(env.PATH);
      assert.equal(collision.status, 0, collision.stderr);
      assert.equal(
        JSON.parse(collision.stdout).plugins[0].module_file,
        join(root, "block.lua"),
      );

      writeFileSync(
        override,
        `#!/bin/sh\nPATH=${quote(env.PATH ?? "")} exec ${quote(launcher)} "$@"\n`,
      );
      writeLocalCheck(override);
      const wrapped = check(restricted);
      assert.equal(wrapped.status, 1);
      assert.match(wrapped.stdout, /could not find the Rex CLI/);

      const ready = (description: string) => {
        const matches = actions().filter(
          ({ name }) => name === "open_agent_sandbox",
        );
        assert.equal(matches.length, 1);
        assert.match(matches[0].description, new RegExp(`^${description}`));
      };
      applyConfig({ launcher });
      ready("Open Agent Sandbox");

      applyConfig({ launcher, pin: compatibleTag });
      ready(upgraded);
      await waitFor(
        "the updated Amber block",
        () =>
          rexControlFlavor(
            JSON.parse(rex("block", "types", "--json")),
          )?.description?.startsWith(upgraded) ?? false,
      );

      applyConfig({ launcher, pin: mismatchTag });
      missing();
      assert.ok(
        pluginState().includes(
          `Lua needs release 99.0.0, but the launcher reported ${version}`,
        ),
      );

      applyConfig({ pin: versionTag });
      ready("Open Agent Sandbox");
      assert.deepEqual(standaloneModules(), generatedModules);
      assert.equal(instance(), server);
      console.log(
        "Amber verified pinned install, launcher diagnostics, restricted PATH and upgrade recovery.",
      );
    },
  };
}
