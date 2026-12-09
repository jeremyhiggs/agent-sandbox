import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  accessSync,
  constants,
  copyFileSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { executable } from "../../../scripts/process.ts";
import { findRexBinary } from "../../rex/session.ts";
import { PACKAGED, ROOT } from "./paths.ts";

const REX_START = "-- agent-sandbox:start";
const REX_END = "-- agent-sandbox:end";
const HERDR_OWNER = ".agent-sandbox-registration";

function info(path: string) {
  return lstatSync(path, { throwIfNoEntry: false });
}

function readFile(path: string): string | undefined {
  const entry = info(path);
  if (!entry) return undefined;
  if (!entry.isFile()) throw new Error(`Refusing to replace non-file: ${path}`);
  return readFileSync(path, "utf8");
}

function installedLauncher(): string {
  if (PACKAGED) {
    const packaged = join(ROOT, "agent-sandbox");
    accessSync(packaged, constants.X_OK);
    return packaged;
  }
  return executable("agent-sandbox");
}

function check(
  command: string,
  args: string[],
  description: string,
  env = process.env,
) {
  try {
    execFileSync(command, args, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 30_000,
      env,
    });
  } catch (error) {
    const failure = error as {
      stderr?: string;
      stdout?: string;
      message?: string;
    };
    throw new Error(
      `${description}: ${failure.stderr?.trim() || failure.stdout?.trim() || failure.message || "unknown error"}`,
    );
  }
}

function registeredRexConfig(original: string, launcher: string, rex: string) {
  const module = join(ROOT, "packages/rex/palette.lua");
  const quote = (value: string) =>
    '"' +
    [...value]
      .map((character) => {
        if (character === '"' || character === "\\") return "\\" + character;
        if (character.charCodeAt(0) < 32)
          return "\\" + character.charCodeAt(0).toString().padStart(3, "0");
        return character;
      })
      .join("") +
    '"';
  const managed = `${REX_START}\ndofile(${quote(module)})(${quote(launcher)}, ${quote(rex)})\n${REX_END}\n`;
  const starts = [...original.matchAll(/^-- agent-sandbox:start\r?$/gm)];
  const ends = [...original.matchAll(/^-- agent-sandbox:end\r?$/gm)];
  if (!starts.length && !ends.length)
    return (
      original + (original && !original.endsWith("\n") ? "\n" : "") + managed
    );
  const start = starts[0]?.index;
  const end = ends[0]?.index;
  if (
    starts.length !== 1 ||
    ends.length !== 1 ||
    start === undefined ||
    end === undefined ||
    start >= end
  )
    throw new Error(
      "Ambiguous or incomplete Agent Sandbox registration markers",
    );
  const previous = original.slice(start, end).replaceAll("\r\n", "\n");
  if (
    !/^-- agent-sandbox:start\ndofile\("[^\n]+\/packages\/rex\/palette\.lua"\)\([^\n]+\)\n$/.test(
      previous,
    )
  )
    throw new Error(
      "Agent Sandbox markers do not enclose a recognized registration",
    );
  const after = end + ends[0][0].length;
  return (
    original.slice(0, start) +
    managed +
    original.slice(original[after] === "\n" ? after + 1 : after)
  );
}

function registerRex(launcher: string): string {
  const rex = findRexBinary();
  const config = resolve(
    process.env.REX_CONFIG ||
      join(
        process.env.XDG_CONFIG_HOME || join(homedir(), ".config"),
        "rex/init.lua",
      ),
  );
  const path = info(config)?.isSymbolicLink() ? realpathSync(config) : config;
  const original = readFile(path);
  const next = registeredRexConfig(original ?? "", launcher, rex);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const candidate = join(dirname(path), `.agent-sandbox-${randomUUID()}.lua`);
  try {
    writeFileSync(candidate, next, {
      flag: "wx",
      mode: info(path)?.mode ?? 0o600,
    });
    check(
      rex,
      ["config", "check", candidate],
      "Rex configuration check failed",
    );
    if (readFile(path) !== original)
      throw new Error(
        "Rex configuration changed during validation; retry registration",
      );
    if (next !== original) renameSync(candidate, path);
  } finally {
    rmSync(candidate, { force: true });
  }
  if (process.env.REX_CONFIG)
    return `Registered Agent Sandbox in ${path}. Reload the Rex server using this configuration.`;
  // Registration always concerns the local installation, even on a terminal
  // inheriting a different host's Rex context.
  const env = { ...process.env };
  delete env.REX_SERVER;
  delete env.REX_BLOCK;
  delete env.REX_SESSION;
  try {
    check(
      rex,
      ["--autostart=false", "config", "reload"],
      `Registered ${path}, but Rex reload failed; run rex config reload on the local host`,
      env,
    );
  } catch (error) {
    if (
      error instanceof Error &&
      /no Rex server is running at .*and autostart is disabled/i.test(
        error.message,
      )
    )
      return `Registered Agent Sandbox in ${path}. Rex will load the configuration on its next start.`;
    throw error;
  }
  return `Registered Agent Sandbox in ${path} and reloaded Rex.`;
}

function validateModDirectory(path: string, owner: string, files: string[]) {
  if (!info(path)) return false;
  if (!info(path)?.isDirectory() || readFile(join(path, HERDR_OWNER)) !== owner)
    throw new Error(`Refusing to replace an unowned Herdr mod: ${path}`);
  for (const file of files) readFile(join(path, file));
  return true;
}

function registerHerdr(launcher: string): string {
  const herdr = executable("herdr-app");
  const appHome = resolve(
    process.env.HERDR_APP_HOME || join(homedir(), ".config/herdr-app"),
  );
  const modsDir = join(appHome, "mods");
  const operations = ["launch", "start", "stop"];
  const mods = operations.map((operation) => {
    const name =
      operation === "launch" ? "agent-sandbox" : `agent-sandbox-${operation}`;
    const path = join(modsDir, name);
    const owner = `${name}\n`;
    const files =
      operation === "launch"
        ? ["main.js", "mod.json"]
        : ["main.js", "mod.json", "launcher.js"];
    const existed = validateModDirectory(path, owner, files);
    return { operation, name, path, owner, files, existed };
  });
  const source = join(ROOT, "packages/herdr");
  const launcherCode = readFileSync(join(source, "launch/main.js"), "utf8");
  // Bind this palette to the corresponding release executable even if Herdr
  // was started without the interactive user's Mise shims on PATH.
  const patched = launcherCode.replace(
    /\bexec\(\s*"agent-sandbox"\s*,/,
    () => `exec(${JSON.stringify(launcher)},`,
  );
  if (patched === launcherCode)
    throw new Error("Could not resolve the packaged Herdr launcher command");
  mkdirSync(appHome, { recursive: true, mode: 0o700 });
  const staging = mkdtempSync(join(appHome, ".agent-sandbox-register-"));
  try {
    for (const mod of mods) {
      const dir = join(staging, mod.name);
      mkdirSync(dir, { mode: 0o700 });
      copyFileSync(
        join(source, mod.operation, "mod.json"),
        join(dir, "mod.json"),
      );
      if (mod.operation === "launch")
        writeFileSync(join(dir, "main.js"), patched);
      else {
        copyFileSync(
          join(source, mod.operation, "main.js"),
          join(dir, "main.js"),
        );
        writeFileSync(join(dir, "launcher.js"), patched);
      }
      writeFileSync(join(dir, HERDR_OWNER), mod.owner, { mode: 0o600 });
      check(herdr, ["check", dir], `Herdr mod check failed (${mod.name})`);
    }
    // Nothing enters the live mods directory until every staged mod passes its check.
    for (const mod of mods)
      if (validateModDirectory(mod.path, mod.owner, mod.files) !== mod.existed)
        throw new Error(`Herdr mod changed during validation: ${mod.path}`);
    mkdirSync(modsDir, { recursive: true, mode: 0o700 });
    for (const mod of mods) {
      const staged = join(staging, mod.name);
      if (!mod.existed) renameSync(staged, mod.path);
      else
        for (const file of mod.files) {
          const target = join(mod.path, file);
          const replacement = join(staged, file);
          if (readFile(target) !== readFile(replacement))
            renameSync(replacement, target);
        }
    }
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
  return `Registered Agent Sandbox launch, start and stop mods in ${modsDir}.`;
}

export function registerIntegration(name: string): { message: string } {
  if (name !== "rex" && name !== "herdr")
    throw new Error("Use register rex or register herdr");
  const launcher = installedLauncher();
  return {
    message: name === "rex" ? registerRex(launcher) : registerHerdr(launcher),
  };
}
