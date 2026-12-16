import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT } from "../packages/cli/src/paths.ts";

export const macos = process.platform === "darwin" && process.arch === "arm64";
const linux = process.platform === "linux" && process.arch === "x64";
assert.ok(macos || linux, "Packaging supports macOS arm64 and Linux x86_64");

export const { version } = JSON.parse(
  readFileSync(join(ROOT, "package.json"), "utf8"),
);
assert.match(version, /^\d+\.\d+\.\d+$/);
export const name = `agent-sandbox-${version}-${macos ? "macos-arm64" : "linux-x64"}`;
export const dist = join(ROOT, ".artifacts", "release");
