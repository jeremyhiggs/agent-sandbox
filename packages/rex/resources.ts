import { readFileSync } from "node:fs";
import { join } from "node:path";
import { getAsset, isSea } from "node:sea";
import { ROOT } from "../cli/src/paths.ts";

export const REX_RESOURCES = [
  "packages/rex/lua/agent_sandbox/control-action.lua",
  "packages/rex/lua/agent_sandbox/control.lua",
  "packages/rex/lua/agent_sandbox/workflows.lua",
] as const;

export function rexResource(file: (typeof REX_RESOURCES)[number]): string {
  return isSea()
    ? getAsset(file, "utf8")
    : readFileSync(join(ROOT, file), "utf8");
}
