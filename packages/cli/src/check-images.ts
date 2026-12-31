import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { failureExitCode } from "../../../scripts/process.ts";
import { selectEngine } from "./runtime.ts";

const [requested, ...extra] = process.argv.slice(2);
if (extra.length)
  throw new Error("Usage: mise run check:image [container|podman|docker]");
const engine = selectEngine(requested, true);

function runStage(script: string, ...args: string[]): number {
  try {
    execFileSync(
      process.execPath,
      [join(import.meta.dirname, script), ...args],
      {
        stdio: "inherit",
      },
    );
    return 0;
  } catch (error) {
    console.error((error as Error).message);
    return failureExitCode(error);
  }
}

const buildStatus =
  runStage("smoke-context.ts", engine) ||
  runStage("profiles.ts", "build", engine);
if (buildStatus) {
  process.exitCode = buildStatus;
} else {
  const runtimeStatus = runStage("profiles.ts", "check", engine);
  // Keep the scan report even when a runtime check fails.
  const scanStatus = runStage("profiles.ts", "scan", engine);
  process.exitCode = runtimeStatus || scanStatus;
}
