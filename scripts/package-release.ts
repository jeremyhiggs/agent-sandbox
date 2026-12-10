import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { build } from "esbuild";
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
  const bundle = join(scratch, "cli.mjs");
  await build({
    absWorkingDir: ROOT,
    entryPoints: ["scripts/sea-entry.ts"],
    bundle: true,
    platform: "node",
    target: "node26",
    format: "esm",
    outfile: bundle,
    legalComments: "eof",
  });
  const sea = join(scratch, "sea.json");
  writeFileSync(
    sea,
    JSON.stringify({
      main: bundle,
      mainFormat: "module",
      output: executable,
      execArgvExtension: "none",
      disableExperimentalSEAWarning: true,
    }),
  );
  execFileSync(process.execPath, ["--build-sea", sea], { stdio: "inherit" });
  execFileSync("/usr/bin/codesign", [
    "--force",
    "--sign",
    "-",
    "--identifier",
    "local.agent-sandbox",
    executable,
  ]);
  copyFileSync(
    join(dirname(process.execPath), "..", "LICENSE"),
    join(release, "NODE-LICENSE.txt"),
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
