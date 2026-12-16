import { existsSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { isSea } from "node:sea";

export const ROOT = isSea()
  ? dirname(realpathSync(process.execPath))
  : resolve(import.meta.dirname, "../../..");
export const CLI_DIR = join(ROOT, "packages", "cli");
export const CLI_ENTRY = join(CLI_DIR, "src", "sandbox.ts");
export const PACKAGED = existsSync(join(ROOT, ".agent-sandbox-release"));
export const CACHE_ROOT = join(
  process.env.XDG_CACHE_HOME ||
    join(
      homedir(),
      process.platform === "darwin" ? "Library/Caches" : ".cache",
    ),
  "agent-sandbox",
);
export const BUILD_ARTIFACTS = PACKAGED
  ? join(CACHE_ROOT, "build")
  : join(ROOT, ".artifacts");
