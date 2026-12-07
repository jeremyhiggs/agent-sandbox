import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = mkdtempSync(join(tmpdir(), "agent-sandbox-smoke-install-"));
const bin = join(root, "bin");
const runtime = join(root, "runtime");
const config = join(runtime, "mise.toml");

try {
  execFileSync(
    process.execPath,
    [
      join(import.meta.dirname, "install.ts"),
      "--bin-dir",
      bin,
      "--install-dir",
      runtime,
    ],
    { stdio: "inherit" },
  );
  execFileSync(
    process.execPath,
    [
      join(import.meta.dirname, "smoke.ts"),
      "--cli",
      join(bin, "agent-sandbox"),
    ],
    { stdio: "inherit" },
  );
} finally {
  try {
    if (existsSync(config))
      execFileSync("mise", ["trust", "--untrust", config], {
        stdio: "inherit",
      });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
