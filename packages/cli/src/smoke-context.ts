import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { ROOT } from "./paths.ts";
import { engineArgs, ensureRootlessPodman, selectEngine } from "./runtime.ts";

const engine = selectEngine(process.argv[2], true);
if (engine === "podman") ensureRootlessPodman();
const root = mkdtempSync(join(tmpdir(), "sandbox-context-"));
const context = join(root, "context"),
  output = join(root, "output");
const allowed = [
  "mise.toml",
  "pnpm-workspace.yaml",
  "packages/cli/image/install.ts",
  "packages/cli/image/artifacts.json",
  "packages/cli/image/apko.lock.json",
  "packages/cli/image/apko.yaml",
  "packages/cli/image/tools/codex/package.json",
  "packages/cli/image/tools/codex/pnpm-lock.yaml",
  ".artifacts/os-probe.tar.gz",
];
const excluded = [
  "host-secret",
  "scripts/private.ts",
  "packages/cli/src/sandbox.ts",
  "packages/herdr/launch/main.js",
  "packages/rex/rex/agent_sandbox/block.lua",
  "packages/cli/image/private.json",
  "packages/cli/image/tools/codex/node_modules/private",
  "packages/cli/image/tools/codex/other.json",
  ".artifacts/handoff.json",
  ".artifacts/codex-lifecycle-example/handoff.json",
];
try {
  mkdirSync(context);
  copyFileSync(join(ROOT, ".dockerignore"), join(context, ".dockerignore"));
  writeFileSync(join(context, "Dockerfile"), "FROM scratch\nCOPY . /\n");
  for (const file of [...allowed, ...excluded]) {
    const path = join(context, file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, "synthetic context probe\n");
  }
  execFileSync(
    engine,
    engineArgs(engine, [
      "build",
      ...(engine === "podman"
        ? [
            "--ignorefile",
            join(context, ".dockerignore"),
            "--output",
            `type=local,dest=${output}`,
          ]
        : [
            "--progress",
            "plain",
            "--output",
            `type=local,dest=${output},platform-split=false`,
          ]),
      context,
    ]),
    { stdio: "inherit" },
  );
  for (const file of allowed)
    assert.ok(existsSync(join(output, file)), `Missing ${file}`);
  for (const file of excluded)
    assert.ok(!existsSync(join(output, file)), `Build context exposed ${file}`);
  console.log(
    "Build context includes declared inputs and excludes worker reports, private files and installed dependencies",
  );
} finally {
  rmSync(root, { recursive: true, force: true });
}
