import { join, resolve } from "node:path";

export const CLI_DIR = resolve(import.meta.dirname, "..");
export const ROOT = resolve(CLI_DIR, "../..");
export const CLI_ENTRY = join(CLI_DIR, "src", "sandbox.ts");
