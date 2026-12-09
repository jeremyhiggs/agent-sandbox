import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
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

const { version } = JSON.parse(
  readFileSync(join(ROOT, "package.json"), "utf8"),
);
const name = `agent-sandbox-${version}-macos-arm64`;
const dist = join(ROOT, ".artifacts", "release");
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
  assert.match(
    execFileSync("file", [binary], { encoding: "utf8" }),
    /Mach-O.*arm64/,
  );
  for (const file of [
    "Dockerfile",
    "mise.toml",
    "mise.lock",
    "packages/cli/image/apko.lock.json",
    "packages/cli/image/versions.json",
    "packages/rex/palette.lua",
    "packages/herdr/launch/main.js",
    "skills/agent-sandbox/SKILL.md",
  ]) {
    assert.deepEqual(
      readFileSync(join(installation, file)),
      readFileSync(join(ROOT, file)),
    );
  }
  for (const file of [".git", ".env", "node_modules", ".artifacts"])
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
  assert.equal(run(["--version"]), `agent-sandbox ${version}\n`);
  assert.match(run(["--help"]), /Usage: agent-sandbox/);
  assert.equal(
    run(["--skill"]),
    readFileSync(join(installation, "skills/agent-sandbox/SKILL.md"), "utf8"),
  );
  execFileSync("git", ["init", "-q", scratch]);
  const context = JSON.parse(
    run(["palette-context", `--mount-git=${scratch}`, "--json"]),
  );
  assert.equal(
    context.data.checkout,
    execFileSync("git", ["-C", scratch, "rev-parse", "--show-toplevel"], {
      encoding: "utf8",
    }).trim(),
  );
  // Test shipped registration entry points without touching any live user
  // configuration. The native app checks are exercised separately.
  const tools = join(scratch, "tools");
  mkdirSync(tools);
  for (const tool of ["rex", "herdr-app"])
    writeFileSync(join(tools, tool), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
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
    assert.ok(
      readFileSync(rexConfig, "utf8").includes(
        join(actual, "packages/rex/palette.lua"),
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
  // Simulate a version switch using an independent installed directory and the
  // same invocation path; the launcher must find that directory's own assets.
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
  unlinkSync(shim);
  symlinkSync(binary, shim);
  assert.notEqual(run(["--skill"]), "# Second release fixture\n");
  assert.equal(run(["--version"]), `agent-sandbox ${version}\n`);
  registerBoth(installation);
  if (process.argv.includes("--live")) {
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
      [join(ROOT, "packages/cli/src/smoke.ts"), "--cli", binary],
      { env, stdio: "inherit", cwd: scratch },
    );
  }
  assert.ok(
    !existsSync(join(installation, ".artifacts")),
    "CLI wrote into release directory",
  );
  console.log(
    `Verified native package ${name} from outside the source checkout`,
  );
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
