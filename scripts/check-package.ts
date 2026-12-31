import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  accessSync,
  constants,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ROOT } from "../packages/cli/src/paths.ts";
import { REX_RESOURCES } from "../packages/rex/resources.ts";
import { dist, macos, name, version } from "./package-target.ts";

const archive = join(dist, `${name}.tar.gz`);
const checksum = createHash("sha256")
  .update(readFileSync(archive))
  .digest("hex");
assert.equal(
  readFileSync(join(dist, "SHA256SUMS"), "utf8"),
  `${checksum}  ${name}.tar.gz\n`,
);
const scratch = mkdtempSync(join(tmpdir(), "agent-sandbox-package-check-"));
try {
  execFileSync("tar", ["-xzf", archive, "-C", scratch]);
  const installation = join(scratch, name);
  const binary = join(installation, "agent-sandbox");
  accessSync(binary, constants.X_OK);
  assert.match(
    execFileSync("file", [binary], { encoding: "utf8" }),
    macos ? /Mach-O.*arm64/ : /ELF 64-bit.*x86-64/,
  );
  if (macos)
    execFileSync("/usr/bin/codesign", ["--verify", "--strict", binary]);
  assert.ok(
    readFileSync(join(installation, "NODE-LICENSE.txt"), "utf8").length,
  );
  for (const file of [
    "Dockerfile",
    "mise.toml",
    "mise.lock",
    "packages/cli/image/apko.lock.json",
    "packages/cli/image/versions.json",
    "packages/herdr/launch/main.js",
    "skills/agent-sandbox/SKILL.md",
  ]) {
    assert.deepEqual(
      readFileSync(join(installation, file)),
      readFileSync(join(ROOT, file)),
    );
  }
  for (const file of [
    ".git",
    ".env",
    "node_modules",
    "skills/rex-block-capture",
    ".artifacts",
    "packages/cli/src/sandbox.ts",
    ...REX_RESOURCES,
  ])
    assert.ok(
      !existsSync(join(installation, file)),
      `Unexpected package file: ${file}`,
    );
  const shim = join(scratch, "agent-sandbox");
  symlinkSync(binary, shim);
  const run = (args: string[], env = process.env) =>
    execFileSync(shim, args, {
      cwd: scratch,
      env,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "inherit"],
    });
  assert.equal(
    run(["--version"], { ...process.env, PATH: "/usr/bin:/bin" }),
    `agent-sandbox ${version}\n`,
  );
  const { rex: rexCli, ...info } = JSON.parse(
    run(["plugin-info", "--json"], { ...process.env, PATH: "/usr/bin:/bin" }),
  ).data;
  assert.deepEqual(info, {
    version,
    launcher: realpathSync(binary),
    root: realpathSync(installation),
    platform: process.platform,
    arch: process.arch,
  });
  if (rexCli) assert.equal(rexCli, realpathSync(rexCli));
  const expectPluginError = (message: RegExp) =>
    assert.throws(
      () => run(["plugin-info", "--json"]),
      (error: unknown) => {
        const failure = error as { status: number; stdout: string };
        return (
          failure.status === 1 &&
          message.test(JSON.parse(failure.stdout).error.message)
        );
      },
    );
  const imageVersions = join(installation, "packages/cli/image/versions.json");
  const saved = readFileSync(imageVersions);
  unlinkSync(imageVersions);
  try {
    expectPluginError(
      /Missing release file: packages\/cli\/image\/versions.json/,
    );
  } finally {
    writeFileSync(imageVersions, saved);
  }
  const manifestPath = join(installation, "package.json");
  const manifestSource = readFileSync(manifestPath, "utf8");
  const installedManifest = JSON.parse(manifestSource);
  try {
    writeFileSync(
      manifestPath,
      JSON.stringify({ ...installedManifest, name: "other-project" }),
    );
    expectPluginError(/release files do not belong to Agent Sandbox/);
    writeFileSync(
      manifestPath,
      JSON.stringify({ ...installedManifest, version: "99.0.0" }),
    );
    expectPluginError(/executable and release files have different versions/);
  } finally {
    writeFileSync(manifestPath, manifestSource);
  }
  assert.match(
    run(["--help"], { ...process.env, PATH: "/usr/bin:/bin" }),
    /Usage: agent-sandbox/,
  );
  assert.equal(
    run(["--skill"], { ...process.env, PATH: "/usr/bin:/bin" }),
    readFileSync(join(installation, "skills/agent-sandbox/SKILL.md"), "utf8"),
  );
  execFileSync("git", ["init", "-q", scratch]);
  {
    const context = JSON.parse(
      run(["palette-context", `--mount-git=${scratch}`, "--json"]),
    );
    assert.equal(
      context.data.checkout,
      execFileSync("git", ["-C", scratch, "rev-parse", "--show-toplevel"], {
        encoding: "utf8",
      }).trim(),
    );
  }
  // Test the shipped register commands without changing live user config.
  // Other tests check the native apps.
  const tools = join(scratch, "tools");
  mkdirSync(tools);
  writeFileSync(join(tools, "herdr-app"), "#!/bin/sh\nexit 0\n", {
    mode: 0o755,
  });
  writeFileSync(
    join(tools, "rex"),
    `#!/bin/sh
if [ "$1" = config ] && [ "$2" = check ]; then
  module=$(sed -n 's/.*module = "\\([^"]*\\)".*/\\1/p' "$3")
  action=$(sed -n 's/^require("\\([^"]*\\)").*/\\1/p' "$3")
  printf '{"plugins":[{"name":"agent-sandbox-control","module":"%s","enabled":true}],"actions":[{"name":"open_agent_sandbox","source":"%s.lua:1"}]}\n' "$module" "$action"
fi
`,
    { mode: 0o755 },
  );
  writeFileSync(
    join(tools, "mise"),
    `#!/bin/sh
set -eu
[ "$1" = -C ] && [ "$3" = exec ] && [ "$4" = -- ]
[ "$MISE_TRUSTED_CONFIG_PATHS" = "$2/mise.toml" ]
cd "$2"
shift 4
exec "$@"
`,
    { mode: 0o755 },
  );
  writeFileSync(
    join(tools, macos ? "container" : "podman"),
    macos
      ? `#!/bin/sh
set -eu
[ "$PWD" = "$EXPECTED_CWD" ]
[ "$1" = ls ]
printf '[]\n'
`
      : `#!/bin/sh
set -eu
[ "$PWD" = "$EXPECTED_CWD" ]
[ "$1" = --remote=false ]
case "$2" in
  info) printf 'true\n' ;;
  ps) printf '[]\n' ;;
  *) exit 1 ;;
esac
`,
    { mode: 0o755 },
  );
  const status = JSON.parse(
    run(["status", "--json"], {
      ...process.env,
      PATH: `${tools}:/usr/bin:/bin`,
      EXPECTED_CWD: realpathSync(scratch),
    }),
  );
  assert.equal(status.ok, true);
  assert.deepEqual(status.data.sandboxes, []);
  const rexConfig = join(scratch, "rex.lua");
  const herdrHome = join(scratch, "herdr");
  const registrationEnv = {
    ...process.env,
    PATH: `${tools}:${process.env.PATH}`,
    REX_CONFIG: rexConfig,
    HERDR_APP_HOME: herdrHome,
  };
  const registerBoth = (dir: string) => {
    for (const integration of ["rex", "herdr"])
      assert.equal(
        JSON.parse(run(["register", integration, "--json"], registrationEnv))
          .ok,
        true,
      );
    const actual = realpathSync(dir);
    const declaration = readFileSync(rexConfig, "utf8");
    const installedVersion: string = JSON.parse(
      readFileSync(join(actual, "package.json"), "utf8"),
    ).version;
    const name = installedVersion.split(".").join("_");
    const module = `agent_sandbox_control_${name}`;
    assert.ok(declaration.includes(`module = "${module}"`));
    assert.ok(declaration.includes(`require("agent_sandbox_${name}").setup{}`));
    assert.ok(
      readFileSync(join(scratch, `agent_sandbox_${name}.lua`), "utf8").includes(
        'name = "open_agent_sandbox"',
      ),
    );
    assert.ok(
      readFileSync(join(scratch, module + ".lua"), "utf8").includes(
        join(actual, "agent-sandbox"),
      ),
    );
    for (const [suffix, file] of [
      ["", "main.js"],
      ["-start", "launcher.js"],
      ["-stop", "launcher.js"],
    ])
      assert.ok(
        readFileSync(
          join(herdrHome, "mods", `agent-sandbox${suffix}`, file),
          "utf8",
        ).includes(join(actual, "agent-sandbox")),
      );
  };
  assert.ok(!existsSync(rexConfig));
  assert.ok(!existsSync(herdrHome));
  registerBoth(installation);
  // Switch versions with a second install folder and the same launch path.
  // The launcher must find that release's own assets.
  const second = join(scratch, "second-release");
  cpSync(installation, second, { recursive: true });
  const [major, minor, patch] = version.split(".").map(BigInt);
  const secondVersion = `${major}.${minor}.${patch + 1n}`;
  const manifest = join(second, "package.json");
  writeFileSync(
    manifest,
    JSON.stringify({
      ...JSON.parse(readFileSync(manifest, "utf8")),
      version: secondVersion,
    }),
  );
  writeFileSync(join(second, ".agent-sandbox-release"), `${secondVersion}\n`);
  writeFileSync(
    join(second, "skills/agent-sandbox/SKILL.md"),
    "# Second release fixture\n",
  );
  unlinkSync(shim);
  symlinkSync(join(second, "agent-sandbox"), shim);
  assert.equal(run(["--skill"]), "# Second release fixture\n");
  assert.equal(run(["--version"]), `agent-sandbox ${secondVersion}\n`);
  registerBoth(second);
  assert.ok(
    existsSync(
      join(scratch, `agent_sandbox_${version.split(".").join("_")}.lua`),
    ),
  );
  unlinkSync(shim);
  symlinkSync(binary, shim);
  assert.notEqual(run(["--skill"]), "# Second release fixture\n");
  assert.equal(run(["--version"]), `agent-sandbox ${version}\n`);
  registerBoth(installation);
  // GitHub-hosted Macs cannot start the Apple Container VM.
  const hostedMac = macos && process.env.RUNNER_ENVIRONMENT === "github-hosted";
  if (
    process.argv.includes("--live") ||
    (process.argv.includes("--smoke") && !hostedMac)
  ) {
    const env = {
      ...process.env,
      XDG_CACHE_HOME: join(ROOT, ".artifacts", "package-cache"),
    };
    execFileSync(binary, ["build", "--profile", "base"], {
      cwd: scratch,
      env,
      stdio: "inherit",
    });
    execFileSync(
      process.execPath,
      [
        join(ROOT, "packages/cli/src", macos ? "smoke.ts" : "smoke-podman.ts"),
        "--cli",
        binary,
      ],
      { env, stdio: "inherit", cwd: scratch },
    );
  }
  assert.ok(
    !existsSync(join(installation, ".artifacts")),
    "CLI wrote into release directory",
  );
  console.log(
    `Verified release package ${name} from outside the source checkout`,
  );
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
