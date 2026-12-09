import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

export const CLI_DIR = resolve(import.meta.dirname, "..");
export const ROOT = resolve(CLI_DIR, "../..");
export const CLI_ENTRY = join(CLI_DIR, "src", "sandbox.ts");
export const PACKAGED = existsSync(join(ROOT, ".agent-sandbox-release"));
export const BUILD_ARTIFACTS = PACKAGED
  ? join(
      process.env.XDG_CACHE_HOME || join(homedir(), "Library", "Caches"),
      "agent-sandbox",
      "build",
    )
  : join(ROOT, ".artifacts");
