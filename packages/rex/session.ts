import { execFileSync } from "node:child_process";
import {
  accessSync,
  constants,
  readFileSync,
  readlinkSync,
  statSync,
} from "node:fs";
import { basename } from "node:path";
import { executable, run } from "../../scripts/process.ts";

export type RexSession = { rex_server: string; rex_session: string };
const REX_CONTROL_FLAVOR = "dev.agent-sandbox.control";

// On a Mac, Rex may see only the login process and miss the pane’s folder.
export function rexPaneProcess(pid: string) {
  if (!/^[1-9]\d*$/.test(pid)) return;
  const read = (file: string, ...args: string[]) =>
    execFileSync(file, args, {
      encoding: "utf8",
      timeout: 1500,
      stdio: ["ignore", "pipe", "ignore"],
    });
  try {
    if (process.platform === "linux") {
      const dir = `/proc/${pid}`;
      if (statSync(dir).uid !== process.getuid?.()) return;
      return {
        name: readFileSync(dir + "/comm", "utf8").trim(),
        cwd: readlinkSync(dir + "/cwd"),
      };
    }
    if (process.platform !== "darwin") return;
    const info = (id: string) =>
      read("/bin/ps", "-p", id, "-o", "uid=,ppid=,comm=")
        .trim()
        .match(/^(\d+)\s+(\d+)\s+(.+)$/);
    let proc = info(pid);
    if (proc?.[1] === "0" && proc[3] === "/usr/bin/login") {
      const child = read("/usr/bin/pgrep", "-P", pid).trim();
      if (!/^[1-9]\d*$/.test(child)) return;
      proc = info(child);
      if (proc?.[2] !== pid) return;
      pid = child;
    }
    if (!proc || Number(proc[1]) !== process.getuid?.()) return;
    const name = basename(proc[3]).replace(/^-/, "");
    const cwd = read("/usr/sbin/lsof", "-a", "-p", pid, "-d", "cwd", "-F0n")
      .split("\0")
      .find((field) => field.startsWith("n/"))
      ?.slice(1);
    // Avoid mounting a different directory if lsof escaped part of its name.
    return { name, cwd: cwd && !/[\\^]/.test(cwd) ? cwd : undefined };
  } catch {
    return undefined;
  }
}

export function localRexPeer(
  status: {
    endpoint?: unknown;
    principal?: { kind?: string; uid?: number };
    rex_version?: unknown;
  } | null,
) {
  const { endpoint, principal, rex_version } = status ?? {};
  if (
    typeof endpoint !== "string" ||
    !endpoint.startsWith("unix:///") ||
    principal?.kind !== "peer" ||
    principal.uid !== process.getuid?.()
  )
    return undefined;
  return { endpoint, version: rex_version };
}

export function rexControlFlavor(
  blockTypes: {
    creators?: {
      plugin?: string;
      availability?: { state?: string };
      flavors?: { flavor: string; description?: string }[];
    }[];
  } | null,
) {
  for (const creator of blockTypes?.creators ?? []) {
    if (creator.availability?.state === "unavailable") continue;
    const flavor = creator.flavors?.find(
      (item) => item.flavor === REX_CONTROL_FLAVOR,
    );
    if (flavor) return { plugin: creator.plugin, ...flavor };
  }
}

export function findRexBinary(): string {
  try {
    return executable("rex");
  } catch {
    return bundledRexBinary();
  }
}

function bundledRexBinary(): string {
  for (const app of ["Rex", "Rex Beta"]) {
    const path = `/Applications/${app}.app/Contents/Helpers/Rex Server.rex/Contents/MacOS/rex`;
    try {
      accessSync(path, constants.X_OK);
      return path;
    } catch {}
  }
  throw new Error("Rex CLI not found. Install Rex or put rex on PATH.");
}

function rex(args: string[], server?: string): string {
  const command = [
    "--autostart=false",
    ...(server ? ["-S", server] : []),
    ...args,
  ];
  try {
    return run("rex", command);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return run(bundledRexBinary(), command);
  }
}

function localRex() {
  const peer = localRexPeer(JSON.parse(rex(["whoami", "--json"])));
  if (!peer)
    throw new Error(
      "--rex requires a running local Rex server over a Unix socket",
    );
  return peer;
}

export function supportsRexControl(version: unknown): boolean {
  const match =
    typeof version === "string" && /^v?(\d+)\.(\d+)\.(\d+)(.*)$/.exec(version);
  return !(
    !match ||
    Number(match[1]) < 1 ||
    (match[1] === "1" && Number(match[2]) < 1) ||
    (match[1] === "1" &&
      match[2] === "1" &&
      match[3] === "0" &&
      match[4].startsWith("-") &&
      Number(/^-preview\.(\d+)/.exec(match[4])?.[1] ?? 0) < 4)
  );
}

export function openRexControl(session?: string, requestedBlock?: string) {
  const { endpoint, version } = localRex();
  if (!supportsRexControl(version))
    throw new Error(
      "The Agent Sandbox block needs Rex Server 1.1 (preview 4 or later).",
    );
  const anchor =
    requestedBlock ?? (session ? undefined : process.env.REX_BLOCK);
  if (!session && !anchor)
    throw new Error(
      "Run agent-sandbox ui from a host Rex terminal or pass --session.",
    );
  if (
    !rexControlFlavor(JSON.parse(rex(["block", "types", "--json"], endpoint)))
  )
    throw new Error(
      "Run agent-sandbox register rex on this host to enable the block.",
    );
  const current = JSON.parse(
    rex(
      [
        "block",
        "inspect",
        ...(anchor ? [anchor] : []),
        ...(session ? ["-s", session] : []),
        "--json",
      ],
      endpoint,
    ),
  );
  const target = current.session_id;
  const origin = current.block?.block_id;
  if (typeof target !== "string" || typeof origin !== "string")
    throw new Error("Rex did not identify the target terminal.");
  const created = JSON.parse(
    rex(
      [
        "block",
        "new",
        "-s",
        target,
        "-b",
        origin,
        "--split",
        "below",
        "--json",
        REX_CONTROL_FLAVOR,
        JSON.stringify({ session_id: target, origin }),
      ],
      endpoint,
    ),
  );
  return {
    rex_session: target,
    block: created.block_id ?? created.block_ids?.[0],
  };
}

export function createRexSession(name: string): RexSession {
  const { endpoint } = localRex();
  const { session_id } = JSON.parse(
    rex(
      ["api", "call", "session.create", JSON.stringify({ label: name })],
      endpoint,
    ),
  );
  if (typeof session_id !== "string" || !session_id.startsWith("session:"))
    throw new Error("Rex did not return a session ID");
  return { rex_server: endpoint, rex_session: session_id };
}

export function runInRex(
  target: RexSession,
  name: string,
  argv: string[],
): string {
  const { block_ids } = JSON.parse(
    rex(
      [
        "run",
        "-s",
        target.rex_session,
        "--label",
        name,
        "--keep-open",
        "--shell=none",
        "--json",
        "--",
        ...argv,
      ],
      target.rex_server,
    ),
  );
  if (typeof block_ids?.[0] !== "string" || !block_ids[0].startsWith("block:"))
    throw new Error("Rex did not return a terminal block ID");
  return block_ids[0];
}

export function listRexBlocks(target: RexSession): string {
  return rex(
    ["block", "ls", "-s", target.rex_session, "--json"],
    target.rex_server,
  );
}

export function deleteRexSession(target: RexSession): void {
  const { sessions } = JSON.parse(rex(["ls", "--json"], target.rex_server));
  if (
    sessions?.some(
      (session: { session_id: string }) =>
        session.session_id === target.rex_session,
    )
  )
    rex(["kill", target.rex_session], target.rex_server);
}
