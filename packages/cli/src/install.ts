import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  globSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { parseArgs } from "node:util";
import { quote } from "../../../scripts/process.ts";
import { CLI_ENTRY, ROOT } from "./paths.ts";

const { values } = parseArgs({
  options: {
    "bin-dir": { type: "string", default: join(homedir(), ".local", "bin") },
    "install-dir": {
      type: "string",
      default: join(homedir(), ".local", "share", "agent-sandbox"),
    },
  },
});
const destination = join(resolve(values["bin-dir"]!), "agent-sandbox");
const installation = resolve(values["install-dir"]!);
const marker = join(installation, ".agent-sandbox-install");
// Mise selects the installed pins; the inner shell restores the
// caller's directory so --mount-git without a path selects their current worktree.
function launcherAt(
  root: string,
  command: string,
  entry = relative(ROOT, CLI_ENTRY),
): string {
  return `#!/bin/sh
exec mise -C ${quote(root)} exec -- sh -c ${quote('cd "$1" || exit\nshift\nexec node "$@"')} ${command} "$PWD" ${quote(join(root, entry))} "$@"
`;
}
function ownsShim(contents: string, roots: string[], command: string): boolean {
  return roots.some((root) =>
    [
      launcherAt(root, command),
      launcherAt(root, command, "scripts/sandbox.ts"),
    ].includes(contents),
  );
}

const launcher = launcherAt(installation, "agent-sandbox");
const commandFile = lstatSync(destination, { throwIfNoEntry: false });
if (commandFile) {
  if (
    !commandFile.isFile() ||
    !ownsShim(
      readFileSync(destination, "utf8"),
      [installation, ROOT],
      "agent-sandbox",
    )
  )
    throw new Error(`Refusing to replace an existing command: ${destination}`);
}
if (
  lstatSync(installation, { throwIfNoEntry: false }) &&
  (!lstatSync(installation).isDirectory() ||
    !existsSync(marker) ||
    readFileSync(marker, "utf8") !== "agent-sandbox\n")
)
  throw new Error(
    `Refusing to replace an unrelated directory: ${installation}`,
  );

// Allowlist runtime files: never copy checkout state, dependencies or secrets.
const files = [
  "Dockerfile",
  ".dockerignore",
  "mise.toml",
  "mise.lock",
  ".trivyignore.yaml",
  "package.json",
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
  ...globSync(
    [
      ".mise/locks/*/*/package.json",
      ".mise/locks/*/*/aube-lock.yaml",
      "scripts/*.ts",
      "packages/*/package.json",
      "packages/cli/src/*.ts",
      "packages/cli/image/*.ts",
      "packages/cli/image/*.json",
      "packages/cli/image/*.yaml",
      "packages/cli/image/tools/*/package.json",
      "packages/cli/image/tools/*/pnpm-lock.yaml",
      "packages/herdr/*/*.js",
      "packages/herdr/*/mod.json",
      "packages/herdr/*.ts",
      "packages/rex/*.lua",
      "packages/rex/*.swift",
      "packages/rex/*.ts",
      "skills/*/SKILL.md",
    ],
    { cwd: ROOT },
  ),
];
mkdirSync(installation, { recursive: true });
writeFileSync(marker, "agent-sandbox\n");
function copy(file: string, destination = file) {
  const target = join(installation, destination);
  mkdirSync(dirname(target), { recursive: true });
  copyFileSync(join(ROOT, file), target);
}

for (const file of files) copy(file);
// Existing Rex init.lua and Herdr setup use these installed palette paths.
copy("packages/rex/palette.lua", "palettes/rex.lua");
for (const operation of ["launch", "start", "stop"]) {
  const target =
    operation === "launch" ? "palettes/herdr" : `palettes/herdr-${operation}`;
  for (const file of ["main.js", "mod.json"])
    copy(`packages/herdr/${operation}/${file}`, join(target, file));
  if (operation !== "launch")
    copy("packages/herdr/launch/main.js", join(target, "launcher.js"));
}
execFileSync("mise", ["trust", join(installation, "mise.toml")], {
  stdio: "inherit",
});
mkdirSync(resolve(values["bin-dir"]!), { recursive: true });
writeFileSync(destination, launcher, { mode: 0o755 });
console.log(`Installed ${destination}`);
console.log(`Runtime copied to ${installation}`);

for (const command of ["agent-container", "codex-container"]) {
  const previous = join(resolve(values["bin-dir"]!), command);
  const roots = [ROOT, join(dirname(ROOT), command)];
  if (
    existsSync(previous) &&
    ownsShim(readFileSync(previous, "utf8"), roots, command)
  ) {
    unlinkSync(previous);
  }
}
