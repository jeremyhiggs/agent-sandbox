import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_DNS } from "../packages/cli/src/build-os.ts";
import { ROOT } from "../packages/cli/src/paths.ts";
import {
  engineArgs,
  ensureRootlessPodman,
  selectEngine,
} from "../packages/cli/src/runtime.ts";

const [requested, ...extra] = process.argv.slice(2);
if (extra.length)
  throw new Error("Usage: mise run check:bootstrap [container|podman|docker]");
const engine = selectEngine(requested, true);
if (engine === "podman") ensureRootlessPodman();
const arch = process.arch;
if (arch !== "arm64" && arch !== "x64")
  throw new Error("Use an arm64 or x64 host");

// The full Bookworm build image includes libatomic for Node on arm64.
const image =
  "docker.io/library/buildpack-deps@sha256:7b33840603e93b1a5ce7bcca1ea536e8bfcc2c2916f176a361641678fb125e4a";
const input = mkdtempSync(join(tmpdir(), "sandbox-bootstrap-"));
try {
  for (const file of [
    "mise.toml",
    "mise.lock",
    ".mise/locks",
    "scripts/ci-setup.sh",
  ])
    cpSync(join(ROOT, file), join(input, file), { recursive: true });
  console.log(`Checking the Linux ${arch} bootstrap with ${engine}`);
  execFileSync(
    engine,
    engineArgs(engine, [
      "run",
      "--rm",
      "--platform",
      arch === "arm64" ? "linux/arm64" : "linux/amd64",
      ...(engine === "container" ? ["--dns", DEFAULT_DNS] : []),
      "--volume",
      `${input}:/repo:ro`,
      "--workdir",
      "/repo",
      "--env",
      "RUNNER_OS=Linux",
      "--env",
      `RUNNER_ARCH=${arch.toUpperCase()}`,
      "--env",
      "RUNNER_TEMP=/tmp",
      "--env",
      "GITHUB_ENV=/tmp/env",
      "--env",
      "GITHUB_PATH=/tmp/path",
      "--env",
      "GITHUB_WORKSPACE=/repo",
      image,
      "bash",
      "scripts/ci-setup.sh",
    ]),
    { stdio: "inherit" },
  );
} finally {
  rmSync(input, { recursive: true, force: true });
}
