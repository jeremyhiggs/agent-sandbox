import { execFileSync } from "node:child_process";
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const TOKEN_FILE = "antigravity-oauth-token";

export function readAgyAuth(home: string): string {
  const path = join(home, ".gemini", "antigravity-cli", TOKEN_FILE);
  const file = lstatSync(path, { throwIfNoEntry: false });
  let contents: string;
  if (file) {
    if (!file.isFile() || realpathSync(path) !== path || file.size > 65_536)
      throw new Error("Antigravity login must be a regular local token file");
    contents = readFileSync(path, "utf8");
  } else {
    if (process.platform !== "darwin" || home !== realpathSync(homedir()))
      throw new Error(
        "No file-backed Antigravity login found in the selected home",
      );
    try {
      contents = execFileSync(
        "/usr/bin/security",
        ["find-generic-password", "-s", "gemini", "-a", "antigravity", "-w"],
        {
          encoding: "utf8",
          stdio: ["ignore", "pipe", "ignore"],
          timeout: 30_000,
        },
      ).trim();
    } catch {
      throw new Error(
        "Could not read the Antigravity login from macOS Keychain. Sign in with agy on the host and allow Keychain access.",
      );
    }
    for (const [prefix, encoding] of [
      ["go-keyring-base64:", "base64"],
      ["go-keyring-encoded:", "hex"],
    ] as const) {
      if (contents.startsWith(prefix)) {
        contents = Buffer.from(
          contents.slice(prefix.length),
          encoding,
        ).toString("utf8");
        break;
      }
    }
  }
  try {
    const { auth_method, token } = JSON.parse(contents);
    if (
      typeof auth_method !== "string" ||
      ![token?.access_token, token?.refresh_token].some(
        (value) => typeof value === "string" && value.length,
      )
    )
      throw new Error();
  } catch {
    throw new Error(
      "Antigravity login is not in the expected OAuth token format",
    );
  }
  return contents;
}

export function copyAgyAuth(
  container: string,
  name: string,
  home: string,
  contents: string,
): void {
  const gemini = join(home, ".gemini");
  const directory = join(gemini, "antigravity-cli");
  try {
    // Keep credentials out of process arguments and diagnostics.
    execFileSync(
      container,
      [
        "exec",
        "-i",
        name,
        "sh",
        "-ec",
        `umask 077
set -C
test ! -L "$1"
test ! -L "$2"
test ! -L "$3"
mkdir -p "$2"
cat > "$3"`,
        "copy-agy-auth",
        gemini,
        directory,
        join(directory, TOKEN_FILE),
      ],
      { input: contents, stdio: ["pipe", "ignore", "ignore"] },
    );
  } catch {
    throw new Error("Could not copy the Antigravity login into the sandbox");
  }
}
