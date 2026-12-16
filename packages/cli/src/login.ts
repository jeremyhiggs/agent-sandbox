import { execFileSync } from "node:child_process";
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { TOKEN_FILE } from "./agy-auth.ts";
import { engineArgs } from "./runtime.ts";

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
  agent: FileLoginAgent | "agy",
  contents: string,
): void {
  const agy = agent === "agy";
  const directory = join(home, agy ? ".gemini/antigravity-cli" : ".claude");
  const paths =
    agent === "opencode"
      ? []
      : [
          ...(agy ? [join(home, ".gemini")] : []),
          directory,
          join(directory, agy ? TOKEN_FILE : "settings.json"),
        ];
  const script =
    agent === "opencode"
      ? "cd / && exec opencode auth import --standalone"
      : `set -C
for path do test ! -L "$path"; done
if [ "$#" -eq 3 ]; then shift; fi
mkdir -p "$1"
cat > "$2"`;
  const command = agy ? "copy-agy-auth" : "import-login";
  // Keep credentials out of arguments and logs, including on failure.
  const args = [
    "exec",
    "-i",
    name,
    "sh",
    "-ec",
    "umask 077\n" + script,
    command,
    ...paths,
  ];
  try {
    execFileSync(container, engineArgs(container, args), {
      input: contents,
      stdio: ["pipe", "ignore", "ignore"],
    });
  } catch {
    const action = agy ? "copy the Antigravity" : `import the ${agent}`;
    throw new Error(`Could not ${action} login into the sandbox`);
  }
}
