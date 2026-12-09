import { copyFileSync, globSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { ROOT } from "./paths.ts";

// Only files needed at runtime; never distribute checkout state or credentials.
export function copyRuntime(destination: string): void {
  const files = [
    "Dockerfile",
    ".dockerignore",
    "mise.toml",
    "mise.lock",
    ".trivyignore.yaml",
    "package.json",
    "pnpm-lock.yaml",
    "pnpm-workspace.yaml",
    "packages/herdr/host.ts",
    "packages/rex/palette.lua",
    "packages/rex/session.ts",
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
        "packages/herdr/*/main.js",
        "packages/herdr/*/mod.json",
        "skills/*/SKILL.md",
      ],
      { cwd: ROOT },
    ),
  ];
  for (const file of files) {
    const target = join(destination, file);
    mkdirSync(dirname(target), { recursive: true });
    copyFileSync(join(ROOT, file), target);
  }
}
