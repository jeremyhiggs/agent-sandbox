import { execFileSync } from "node:child_process";
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";

export type FileLoginAgent = "claude" | "opencode";

export function readLoginFile(agent: FileLoginAgent, filename: string) {
  const path = resolve(filename);
  try {
    const file = lstatSync(path);
    if (!file.isFile() || (file.mode & 0o077) !== 0 || file.size > 1_048_576)
      throw new Error();
    const canonicalPath = realpathSync(path);
    const contents = readFileSync(canonicalPath, "utf8");
    if (agent === "claude") {
      const token = contents.trim();
      if (!token || /\s/.test(token)) throw new Error();
      return {
        path: canonicalPath,
        contents: JSON.stringify({ env: { CLAUDE_CODE_OAUTH_TOKEN: token } }),
      };
    }
    const exported = JSON.parse(contents);
    if (!Array.isArray(exported) || !exported.length) throw new Error();
    return { path: canonicalPath, contents };
  } catch {
    throw new Error(
      "Login file must be a private, regular file containing the selected agent's exported credentials (chmod 600)",
    );
  }
}

export function importLoginFile(
  container: string,
  name: string,
  home: string,
  agent: FileLoginAgent,
  contents: string,
): void {
  const directory = join(home, ".claude");
  const script =
    agent === "claude"
      ? `umask 077
set -C
test ! -L "$1"
test ! -L "$2"
mkdir -p "$1"
cat > "$2"`
      : `umask 077
cd /
exec opencode auth import --standalone`;
  try {
    execFileSync(
      container,
      [
        "exec",
        "-i",
        name,
        "sh",
        "-ec",
        script,
        "import-login",
        ...(agent === "claude"
          ? [directory, join(directory, "settings.json")]
          : []),
      ],
      { input: contents, stdio: ["pipe", "ignore", "ignore"] },
    );
  } catch {
    throw new Error(`Could not import the ${agent} login into the sandbox`);
  }
}
