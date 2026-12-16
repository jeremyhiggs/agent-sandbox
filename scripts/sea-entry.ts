import { accessSync, constants } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { ROOT } from "../packages/cli/src/paths.ts";
import { main } from "../packages/cli/src/sandbox.ts";
import { executable } from "./process.ts";

const config = join(ROOT, "mise.toml");
const caller = process.env.AGENT_SANDBOX_MISE_CWD;
const activated =
  caller !== undefined && process.env.MISE_TRUSTED_CONFIG_PATHS === config;
delete process.env.AGENT_SANDBOX_MISE_CWD;

function findMise() {
  try {
    return executable("mise");
  } catch {
    for (const path of [
      join(homedir(), ".local/bin/mise"),
      "/opt/homebrew/bin/mise",
      "/usr/local/bin/mise",
    ]) {
      try {
        accessSync(path, constants.X_OK);
        return path;
      } catch {}
    }
    throw new Error("Install Mise and put it on PATH.");
  }
}

try {
  if (activated) process.chdir(caller);
  await main(() => {
    if (activated) return;
    // Load the release pins and keep the caller's folder.
    const mise = findMise();
    if (!process.execve) throw new Error("Node SEA requires process.execve.");
    process.execve(
      mise,
      [
        mise,
        "-C",
        ROOT,
        "exec",
        "--",
        process.execPath,
        ...process.argv.slice(2),
      ],
      {
        ...process.env,
        MISE_TRUSTED_CONFIG_PATHS: config,
        AGENT_SANDBOX_MISE_CWD: process.cwd(),
      },
    );
  });
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
