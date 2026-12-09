import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ROOT } from "../packages/cli/src/paths.ts";
import { copyRuntime } from "../packages/cli/src/runtime-files.ts";

assert.equal(process.platform, "darwin", "Packaging requires macOS");
assert.equal(process.arch, "arm64", "Packaging requires Apple silicon");
const { version } = JSON.parse(
  readFileSync(join(ROOT, "package.json"), "utf8"),
);
assert.match(version, /^\d+\.\d+\.\d+$/);
const name = `agent-sandbox-${version}-macos-arm64`;
const dist = join(ROOT, ".artifacts", "release");
const scratch = mkdtempSync(join(tmpdir(), "agent-sandbox-package-"));
const release = join(scratch, name);
try {
  mkdirSync(release);
  copyRuntime(release);
  writeFileSync(join(release, ".agent-sandbox-release"), `${version}\n`);
  const executable = join(release, "agent-sandbox");
  execFileSync(
    "xcrun",
    [
      "clang",
      "-arch",
      "arm64",
      "-O2",
      "-Wall",
      "-Wextra",
      "-Werror",
      join(ROOT, "packages/cli/launcher.c"),
      "-o",
      executable,
    ],
    { stdio: "inherit" },
  );
  mkdirSync(dist, { recursive: true });
  const archive = `${name}.tar.gz`;
  execFileSync("tar", ["-czf", join(dist, archive), "-C", scratch, name], {
    stdio: "inherit",
    env: { ...process.env, COPYFILE_DISABLE: "1" },
  });
  const digest = createHash("sha256")
    .update(readFileSync(join(dist, archive)))
    .digest("hex");
  writeFileSync(join(dist, "SHA256SUMS"), `${digest}  ${archive}\n`);
  console.log(join(dist, archive));
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
