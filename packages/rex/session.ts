import { accessSync, constants } from "node:fs";
import { executable, run } from "../../scripts/process.ts";

export type RexSession = { rex_server: string; rex_session: string };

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

export function createRexSession(name: string): RexSession {
  const { endpoint, principal } = JSON.parse(rex(["whoami", "--json"]));
  if (
    typeof endpoint !== "string" ||
    !endpoint.startsWith("unix:///") ||
    principal?.kind !== "peer" ||
    principal.uid !== process.getuid?.()
  )
    throw new Error(
      "--rex requires a running local Rex server over a Unix socket",
    );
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
