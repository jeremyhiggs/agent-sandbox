import { execFileSync } from "node:child_process";
import { accessSync, constants } from "node:fs";
import { delimiter, join, resolve } from "node:path";

export function run(command: string, args: string[]): string {
  return execFileSync(command, args, {
    encoding: "utf8",
    stdio: ["inherit", "pipe", "inherit"],
  });
}

export function failureExitCode(error: unknown): number {
  const failure = error as {
    exitCode?: number;
    status?: number;
    code?: string;
  };
  return (
    failure.exitCode ??
    failure.status ??
    (failure.code === "ENOENT" ? 127 : failure.code === "EACCES" ? 126 : 1)
  );
}

export function executable(name: string): string {
  for (const dir of (process.env.PATH ?? "").split(delimiter)) {
    const path = join(dir, name);
    try {
      accessSync(path, constants.X_OK);
      return resolve(path);
    } catch {}
  }
  throw new Error(`Required host command not found: ${name}`);
}

export function quote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}
