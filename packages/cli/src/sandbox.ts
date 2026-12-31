import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  accessSync,
  constants,
  type Dirent,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import {
  basename,
  dirname,
  join,
  posix,
  relative,
  resolve,
  sep,
} from "node:path";
import { getAsset, isSea } from "node:sea";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { executable, failureExitCode, run } from "../../../scripts/process.ts";
import {
  appTarget,
  CORE_LABEL,
  CORE_SOCKET_LABEL,
  HERDR_LABEL,
  hcTransport,
  hostHC,
  PODMAN_LABEL,
  registerSandbox,
  runOnSandbox,
  SPACE_LABEL,
  TAB_LABEL,
  unregisterSandbox,
  VIA_LABEL,
} from "../../herdr/host.ts";
import {
  createRexSession,
  deleteRexSession,
  listRexBlocks,
  openRexControl,
  type RexSession,
  rexPaneProcess,
  runInRex,
} from "../../rex/session.ts";
import { AGENTS, type Agent } from "../image/packages.ts";
import { readAgyAuth } from "./agy-auth.ts";
import {
  buildImage,
  DEFAULT_DNS,
  defaultImage,
  hasLocalImage,
  prepareBuild,
} from "./build-os.ts";
import { importLoginFile, readLoginFile } from "./login.ts";
import { CACHE_ROOT, PACKAGED, ROOT } from "./paths.ts";
import { registerIntegration } from "./register.ts";
import {
  engineArgs,
  ensureRootlessPodman,
  hasPodmanImage,
  localEngine,
  runEngine,
  selectEngine,
} from "./runtime.ts";
import { scanImage } from "./vulnerabilities.ts";

export { quote, run } from "../../../scripts/process.ts";
export { ROOT } from "./paths.ts";
export const CODEX_SQLITE_HOME = "/var/lib/agent-sandbox/codex";
const CODEX_AUTH_FILE = "auth.json";
export const MANAGED_LABEL = "dev.agent-container.managed";
export const DEV_FIXTURE_LABEL = "dev.agent-container.development-root";
const LEGACY_LABEL = "dev.codex-sandbox.managed";
const REX_SESSION_LABEL = "dev.agent-container.rex-session";
const REX_SERVER_LABEL = "dev.agent-container.rex-server";
const REX_AUTO_REMOVE_LABEL = "dev.agent-container.rex-auto-remove";
const REX_LOGIN_LABEL = "dev.agent-container.rex-login";
const CHECKOUT_LABEL = "dev.agent-container.checkout";
const NESTED_LABEL = "dev.agent-container.nested-containers";
const NESTED_HOME = "/var/lib/agent-sandbox/podman";
const NESTED_RUNTIME = "/run/agent-sandbox-podman";

function inside(path: string, parent: string): boolean {
  return (
    path === parent ||
    path.startsWith(parent.endsWith(sep) ? parent : parent + sep)
  );
}
// Host volumes may ignore case even though the Linux guest does not.
// realpathSync resolves links but does not normalize pathname case.
function hostInside(path: string, parent: string): boolean {
  const root = statSync(parent, { bigint: true, throwIfNoEntry: false });
  if (!root) return false;
  let current = path;
  while (true) {
    const entry = statSync(current, { bigint: true, throwIfNoEntry: false });
    if (entry?.dev === root.dev && entry.ino === root.ino) return true;
    const next = dirname(current);
    if (next === current) return false;
    current = next;
  }
}
function file(path: string): boolean {
  return existsSync(path) && lstatSync(path).isFile();
}
function pointer(path: string): string {
  return resolve(dirname(path), readFileSync(path, "utf8").trim());
}

function directory(path: string): boolean {
  return existsSync(path) && statSync(path).isDirectory();
}

function gitProbe(git: string, cwd: string, args: string[]): string {
  const env = { ...process.env };
  for (const key of Object.keys(env))
    if (key.startsWith("GIT_")) delete env[key];
  return execFileSync(git, ["rev-parse", ...args], {
    cwd,
    env,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  });
}

function gitMetadata(path: string): string {
  const git = executable("git");
  try {
    return realpathSync(gitProbe(git, "/", ["--resolve-git-dir", path]).trim());
  } catch {
    throw new Error(`Invalid Git metadata directory: ${path}`);
  }
}

export function repositoryMounts(checkout: string): string[] {
  const mounts = new Set([realpathSync(checkout)]);
  let git = join(checkout, ".git");
  const info = lstatSync(git, { throwIfNoEntry: false });
  if (info?.isSymbolicLink())
    throw new Error(`Git metadata cannot be a symlink: ${git}`);
  if (info?.isDirectory()) gitMetadata(git);
  else if (file(git)) {
    const text = readFileSync(git, "utf8").trim();
    if (!text.startsWith("gitdir: "))
      throw new Error(`Unrecognized Git pointer: ${git}`);
    git = realpathSync(resolve(checkout, text.slice(8)));
    const backlink = join(git, "gitdir");
    const commondir = join(git, "commondir");
    if (
      !file(backlink) ||
      pointer(backlink) !== join(checkout, ".git") ||
      !file(commondir)
    ) {
      throw new Error(
        `Git metadata is not registered to this worktree: ${git}`,
      );
    }
    const common = gitMetadata(pointer(commondir));
    if (git !== join(common, "worktrees", basename(git)))
      throw new Error(
        `Worktree is not registered in this common Git store: ${git}`,
      );
    gitMetadata(git);
    mounts.add(common);
  } else if (info) throw new Error(`Invalid Git metadata: ${git}`);
  return [...mounts].sort();
}

function directSymlinkTarget(path: string): string {
  const target = resolve(dirname(path), readlinkSync(path));
  const canonical = realpathSync(path);
  if (target !== canonical)
    throw new Error(
      `Unsupported chained symlink: ${path}; use a direct canonical target`,
    );
  return target;
}

export function withSymlinkTargets(paths: string[], home?: string): string[] {
  const mounts = new Set<string>();
  function approve(path: string) {
    if (home && hostInside(home, path))
      throw new Error(`Refusing a mount that exposes host home: ${path}`);
    mounts.add(path);
  }
  for (const path of paths) {
    approve(path);
    const info = lstatSync(path);
    if (info.isSymbolicLink()) approve(directSymlinkTarget(path));
    else if (info.isDirectory()) {
      if (realpathSync(path) !== path)
        throw new Error(`Skill root cannot use symlinked ancestors: ${path}`);
      // Only the host's direct skill links approve more roots. Contents
      // of those roots can be writable through a separately shared checkout.
      for (const entry of readdirSync(path, { withFileTypes: true })) {
        const child = join(path, entry.name);
        if (entry.isSymbolicLink() && existsSync(child))
          approve(directSymlinkTarget(child));
      }
    }
  }
  const visited = new Set<string>();
  function visit(path: string) {
    if (visited.has(path)) return;
    visited.add(path);
    const info = lstatSync(path);
    if (info.isSymbolicLink()) {
      const target = directSymlinkTarget(path);
      if (
        ![...mounts].some(
          (root) => inside(target, root) && hostInside(target, root),
        )
      )
        throw new Error(
          `Nested skill symlink points outside approved skill roots: ${path}`,
        );
      visit(target);
    } else if (info.isDirectory()) {
      for (const entry of readdirSync(path, { withFileTypes: true })) {
        const child = join(path, entry.name);
        if (
          entry.isDirectory() ||
          (entry.isSymbolicLink() && existsSync(child))
        )
          visit(child);
      }
    }
  }
  for (const path of paths) visit(path);
  return [...mounts].sort();
}

type Mount = { source: string; readonly: boolean };
type MountOptions = {
  volume?: string[];
  "mount-codex-auth"?: boolean;
  "mount-skills"?: boolean;
};

function directoryMount(spec: string): Mount & { target: string } {
  const parts = spec.split(":");
  const [source, target, access] = parts;
  if (
    parts.length !== 3 ||
    !source ||
    !target ||
    !posix.isAbsolute(target) ||
    !["ro", "rw"].includes(access) ||
    /[,\n]/.test(spec)
  )
    throw new Error("--volume requires SOURCE:/absolute/TARGET:ro|rw");
  return {
    source: resolve(source),
    target: posix.resolve(target),
    readonly: access === "ro",
  };
}

export function mountPlan(
  checkout: string | undefined,
  home: string,
  options: MountOptions = {},
): Map<string, Mount> {
  const hostHome = realpathSync(homedir());
  const mounts = new Map<string, Mount>(
    (checkout ? repositoryMounts(checkout) : []).map((path) => [
      path,
      { source: path, readonly: false },
    ]),
  );
  const codex = join(home, ".codex");
  if (options["mount-codex-auth"]) {
    if (!directory(codex)) throw new Error(`Missing Codex directory: ${codex}`);
    if (lstatSync(codex).isSymbolicLink())
      throw new Error(
        `Codex directory cannot be a symlink in this initial version: ${codex}`,
      );
    if (
      [...mounts.keys()].some(
        (path) => hostInside(codex, path) || hostInside(path, codex),
      )
    )
      throw new Error(
        "Git sharing cannot also expose the host Codex directory",
      );
    const auth = join(codex, CODEX_AUTH_FILE);
    if (!lstatSync(auth, { throwIfNoEntry: false })?.isFile())
      throw new Error(
        `Codex ${CODEX_AUTH_FILE} must be an existing regular file: ${auth}. Sign in on the host with file-backed credentials first.`,
      );
    mounts.set(auth, { source: auth, readonly: true });
  }
  const skills = join(home, ".agents", "skills");
  let skillRoots: string[] = [];
  if (options["mount-skills"]) {
    if (!existsSync(skills))
      throw new Error(`Missing agent skills directory: ${skills}`);
    skillRoots = withSymlinkTargets([skills], home);
    for (const path of skillRoots)
      mounts.set(path, { source: path, readonly: true });
  }
  if (
    options["mount-codex-auth"] &&
    skillRoots.some((root) => hostInside(codex, root))
  )
    throw new Error(
      "The host Codex directory cannot also be a shared skill root",
    );
  const plan = new Map<string, Mount>();
  for (const [path, mount] of [...mounts.entries()].sort(
    ([a], [b]) => a.length - b.length,
  )) {
    if (hostInside(home, path) || hostInside(hostHome, path))
      throw new Error(`Refusing to expose host home: ${path}`);
    const inherited = [...plan.entries()]
      .filter(([parent]) => inside(path, parent))
      .at(-1)?.[1].readonly;
    mount.readonly ||= inherited === true;
    if (inherited !== mount.readonly) plan.set(path, mount);
  }
  for (const spec of options.volume ?? []) {
    const { target, readonly, source: requested } = directoryMount(spec);
    if (!directory(requested))
      throw new Error(
        `Mount source must be an existing directory: ${requested}`,
      );
    const source = realpathSync(requested);
    if (hostInside(home, source) || hostInside(hostHome, source))
      throw new Error(`Refusing to expose host home: ${source}`);
    if (
      options["mount-codex-auth"] &&
      (hostInside(codex, source) || hostInside(source, codex))
    )
      throw new Error(
        "Directory mounts cannot expose host Codex state with --mount-codex-auth",
      );
    if (
      !readonly &&
      skillRoots.some(
        (root) => hostInside(source, root) || hostInside(root, source),
      )
    )
      throw new Error(
        "A writable directory mount cannot also expose read-only shared skills",
      );
    const reserved = [
      "/proc",
      "/sys",
      "/dev",
      "/run",
      "/var/run",
      CODEX_SQLITE_HOME,
      "/tmp/agent-hc.sock",
    ];
    if (
      inside(home, target) ||
      reserved.some((path) => inside(target, path) || inside(path, target)) ||
      (options["mount-codex-auth"] &&
        (inside(target, codex) || inside(codex, target)))
    )
      throw new Error(
        `Mount target overlaps a reserved guest runtime path: ${target}`,
      );
    if (
      [...plan.keys()].some(
        (path) => inside(target, path) || inside(path, target),
      )
    )
      throw new Error(`Mount target overlaps another volume: ${target}`);
    plan.set(target, { source, readonly });
  }
  return new Map([...plan].sort(([a], [b]) => a.localeCompare(b)));
}

export function checkoutRoot(path: string): string {
  let current = realpathSync(path);
  if (!directory(current))
    throw new Error(`--mount-git requires a directory: ${path}`);
  while (true) {
    if (lstatSync(join(current, ".git"), { throwIfNoEntry: false }))
      return current;
    const parent = dirname(current);
    if (parent === current) throw new Error(`No Git checkout found at ${path}`);
    current = parent;
  }
}
export function ensureContainerService(container: string): void {
  const running = () => {
    const probe = spawnSync(container, ["system", "status"], {
      stdio: "ignore",
    });
    if (probe.error) throw probe.error;
    return probe.status === 0;
  };
  if (running()) return;

  const startup = spawnSync(
    container,
    ["system", "start", "--disable-kernel-install"],
    {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  if (startup.error) throw startup.error;
  if (startup.status === 0) {
    process.stderr.write(startup.stdout);
    process.stderr.write(startup.stderr);
    return;
  }
  // Another launcher may have started the service after the first probe.
  if (running()) return;
  const detail = startup.stderr.trim() || startup.stdout.trim();
  throw Object.assign(
    new Error(
      detail
        ? `Could not start Apple Container. ${detail}`
        : "Could not start Apple Container.",
    ),
    { exitCode: startup.status ?? 1 },
  );
}
function requireName(name: string): string {
  if (!/^[a-z0-9][a-z0-9_-]{0,49}$/.test(name))
    throw new Error(
      "--name is required; use 1-50 lowercase letters, digits, hyphens or underscores",
    );
  return name;
}
type Labels = Record<string, string>;

function rexSession(labels: Labels): RexSession | undefined {
  if (labels[REX_SESSION_LABEL])
    return {
      rex_server: labels[REX_SERVER_LABEL],
      rex_session: labels[REX_SESSION_LABEL],
    };
}

function gitIdentityEnvironment(
  checkout: string | undefined,
  options: Pick<Options, "git-name" | "git-email">,
): Record<string, string> {
  const values: Record<string, string> = {};
  const env = { ...process.env };
  for (const key of [
    "GIT_DIR",
    "GIT_WORK_TREE",
    "GIT_COMMON_DIR",
    "GIT_INDEX_FILE",
    "GIT_AUTHOR_DATE",
    "GIT_COMMITTER_DATE",
  ])
    delete env[key];
  let unavailable = false;
  for (const role of ["AUTHOR", "COMMITTER"]) {
    let name = options["git-name"],
      email = options["git-email"];
    if (checkout && (name === undefined || email === undefined)) {
      if (name !== undefined) env[`GIT_${role}_NAME`] = name;
      if (email !== undefined) env[`GIT_${role}_EMAIL`] = email;
      try {
        const identity = execFileSync(
          "git",
          [
            "-C",
            checkout,
            "-c",
            "user.useConfigOnly=true",
            "var",
            `GIT_${role}_IDENT`,
          ],
          {
            env,
            encoding: "utf8",
            stdio: ["ignore", "pipe", "ignore"],
          },
        ).trimEnd();
        const match = identity.match(/^(.*) <([^<>]*)> -?\d+ [+-]\d{4}$/);
        if (!match)
          throw new Error(
            `Unexpected host Git ${role.toLowerCase()} identity format`,
          );
        name ??= match[1];
        email ??= match[2];
      } catch (error) {
        if ((error as { status?: number }).status !== 128) throw error;
        unavailable = true;
      }
    }
    if (name !== undefined) values[`GIT_${role}_NAME`] = name;
    if (email !== undefined) values[`GIT_${role}_EMAIL`] = email;
  }
  if (unavailable)
    console.error(
      "Host Git identity is unavailable; configure it on the host or use --git-name and --git-email.",
    );
  return values;
}

const defaultCpus = "4";
const defaultMemory = "4G";
const engine = localEngine();
const podman = engine === "podman";
const guest = (...args: string[]) => runEngine(engine, args);

type Sandbox = { id: string; labels: Labels };

function isManaged(labels?: Labels): boolean {
  return (
    labels?.[MANAGED_LABEL] === "true" ||
    (!podman && labels?.[LEGACY_LABEL] === "true")
  );
}

export function* listGuests(): Generator<{
  name: string;
  labels: Labels;
  state: string;
}> {
  const listing = guest(podman ? "ps" : "ls", "--all", "--format", "json");
  for (const item of JSON.parse(listing) ?? []) {
    if (podman)
      yield {
        name: item.Names?.[0],
        labels: item.Labels,
        state: item.State === "exited" ? "stopped" : item.State,
      };
    else
      yield {
        name: item.configuration.id,
        labels: item.configuration.labels,
        state: item.status.state,
      };
  }
}

function inspectGuest(name: string) {
  requireName(name);
  const [info] = JSON.parse(
    podman ? guest("container", "inspect", name) : guest("inspect", name),
  );
  const labels = podman ? info?.Config?.Labels : info?.configuration?.labels;
  if (
    !isManaged(labels) ||
    (podman && (info.Name !== name || !/^[a-f0-9]{64}$/.test(info.Id)))
  )
    throw new Error(`Guest is not owned by this launcher: ${name}`);
  return { info, labels };
}

function inspectSandbox(name: string): Sandbox & { autoRemove: boolean } {
  const { info, labels } = inspectGuest(name);
  // Use the ID in case a new guest takes this name.
  return {
    id: podman ? info.Id : name,
    labels,
    autoRemove: podman && info.HostConfig?.AutoRemove === true,
  };
}

function rexPreview(args: string[]) {
  if (process.env.AGENT_SANDBOX_REX_PREVIEW !== "1" || !podman)
    throw new Error(
      "Rex sandbox preview requires opt-in and local rootless Podman",
    );
  const { values } = parseArgs({
    args,
    options: {
      json: { type: "boolean" },
      session: { type: "string" },
    },
  });
  const endpoint = process.env.REX_SERVER;
  const session = values.session;
  if (
    !endpoint?.startsWith("unix:///") ||
    !session ||
    !/^session:[0-9a-f-]{36}$/.test(session)
  )
    throw new Error("Select a local Rex sandbox session");
  const matches = (labels: Labels) =>
    isManaged(labels) &&
    labels[REX_SERVER_LABEL] === endpoint &&
    labels[REX_SESSION_LABEL] === session;
  ensureRootlessPodman();
  const entries = [...listGuests()].filter(({ labels }) => matches(labels));
  if (entries.length !== 1)
    throw new Error(
      "The current Rex session must belong to one managed sandbox",
    );
  const { name } = entries[0];
  const { info, labels } = inspectGuest(name);
  if (!matches(labels))
    throw new Error("The sandbox changed. Open its panel again.");

  const state =
    info.State?.Status === "exited" ? "stopped" : info.State?.Status;
  const login = labels[REX_LOGIN_LABEL] ?? "Unknown (older sandbox)";
  const reported: { Source: string; Destination: string; RW: boolean }[] =
    info.Mounts;
  if (!Array.isArray(reported) || typeof state !== "string")
    throw new Error("Podman returned incomplete sandbox details");
  const mounts = reported.map(({ Source, Destination, RW }) => {
    if (
      typeof Source !== "string" ||
      typeof Destination !== "string" ||
      typeof RW !== "boolean"
    )
      throw new Error("Podman returned incomplete mount details");
    return { source: Source, target: Destination, mode: RW ? "rw" : "ro" };
  });
  const tmpfs: Record<string, string> = info.HostConfig?.Tmpfs ?? {};
  for (const [target, options] of Object.entries(tmpfs)) {
    if (!mounts.some((mount) => mount.target === target))
      mounts.push({
        source: "tmpfs",
        target,
        mode: options.split(",").includes("ro") ? "ro" : "rw",
      });
  }
  return {
    name,
    state,
    login,
    mounts,
    auto_remove: info.HostConfig?.AutoRemove === true,
  };
}

function prepareDirectories(id: string, nested: boolean, paths: string[] = []) {
  if (nested && podman) {
    try {
      // Open TUN as the workload user before the root setup step.
      guest(
        "exec",
        id,
        "node",
        "-e",
        'require("node:fs").openSync(process.argv[1], "r+")',
        "/dev/net/tun",
      );
    } catch (cause) {
      throw new Error(
        "Nested Podman needs guest read/write access to /dev/net/tun. Check device permissions and SELinux policy or use --no-nested-containers.",
        { cause },
      );
    }
  }
  // Linux lends the inner guest IDs above 1000 and shares the outer
  // guest hostname. Only the runtime tmpfs needs setup again on restart.
  let setup = "";
  if (nested && podman && paths.length)
    setup = `sed -i 's/^sandbox:.*/sandbox:1001:64536/' /etc/subuid /etc/subgid
sed -i '1a utsns = "host"' "$CONTAINERS_CONF_OVERRIDE"`;
  else if (nested && !podman)
    setup = `chgrp 1000 /dev/net/tun
chmod 0660 /dev/net/tun`;
  guest(
    "exec",
    "--user",
    "0",
    id,
    "sh",
    "-ec",
    `${setup}
mkdir -p -- "$@"
chown -h 1000:1000 -- "$@"
${nested ? 'chmod 0700 "$1"' : ""}`,
    "prepare-podman",
    ...(nested ? [NESTED_RUNTIME] : []),
    ...paths,
  );
}

export function createSandbox(options: Options): Sandbox {
  const name = requireName(options.name ?? "");
  if (options.herdr && name.length > 32)
    throw new Error("--herdr requires a sandbox name of at most 32 characters");
  const checkout =
    options["mount-git"] !== undefined
      ? checkoutRoot(resolve(options["mount-git"]))
      : undefined;
  if (checkout?.endsWith("/*"))
    throw new Error(
      "Git treats this checkout path as a safe.directory wildcard",
    );
  const workdir = checkout ?? "/workspace";
  const home = realpathSync(options.home ?? homedir());
  const mounts = mountPlan(checkout, home, options);
  const overlapsMount = (root: string) =>
    [...mounts].some(
      ([target, { source }]) =>
        inside(root, target) ||
        inside(target, root) ||
        hostInside(root, source) ||
        hostInside(source, root),
    );
  const fileAgent =
    options["login-file"] &&
    (options.agent === "claude" || options.agent === "opencode")
      ? options.agent
      : undefined;
  const loginRoots =
    fileAgent === "claude"
      ? [join(home, ".claude"), join(home, ".claude.json")]
      : fileAgent === "opencode"
        ? [
            join(home, ".local", "share", "opencode"),
            join(home, ".config", "opencode"),
            join(home, ".local", "state", "opencode"),
          ]
        : [];
  if (loginRoots.some(overlapsMount))
    throw new Error("Mounts cannot overlap the selected agent's login state");
  const loginFile = fileAgent
    ? readLoginFile(fileAgent, options["login-file"]!)
    : undefined;
  if (
    loginFile &&
    [...mounts.values()].some(({ source }) =>
      hostInside(loginFile.path, source),
    )
  )
    throw new Error("Login file cannot be inside a shared host directory");
  let agyAuth: string | undefined;
  if (options["copy-agy-auth"]) {
    const gemini = join(home, ".gemini");
    if (overlapsMount(gemini))
      throw new Error(
        "Mounts cannot overlap Antigravity state with --copy-agy-auth",
      );
    agyAuth = readAgyAuth(home);
  }
  const nested = !options["no-nested-containers"];
  if (
    podman &&
    nested &&
    [
      "/etc/subuid",
      "/etc/subgid",
      NESTED_HOME,
      NESTED_RUNTIME,
      "/dev/net/tun",
    ].some(overlapsMount)
  )
    throw new Error("Mounts cannot overlap nested Podman setup files");
  const identity = gitIdentityEnvironment(checkout, options);
  // Keep host-relative paths for shared skills and Codex auth.
  const codex = join(home, ".codex");
  const sharedCodex = options["mount-codex-auth"];
  const container = executable(engine);
  const labels: Labels = {
    [MANAGED_LABEL]: "true",
    [HERDR_LABEL]: String(options.herdr),
    [CHECKOUT_LABEL]: workdir,
  };
  const developmentRoot = options["development-root"];
  if (developmentRoot)
    labels[DEV_FIXTURE_LABEL] = realpathSync(developmentRoot);
  if (nested) labels[NESTED_LABEL] = "true";
  const args = [
    ...(podman
      ? ["create", "--pull=never", "--http-proxy=false"]
      : ["run", "--detach"]),
    "--name",
    name,
    "--cpus",
    options.cpus ?? defaultCpus,
    "--memory",
    options.memory ?? defaultMemory,
    "--workdir",
    checkout ?? "/",
    "--env",
    `HOME=${home}`,
    "--env",
    "AGENT_BROWSER_SOCKET_DIR=/tmp/agent-browser",
    "--env",
    `CODEX_SQLITE_HOME=${CODEX_SQLITE_HOME}`,
  ];
  if (options.dns || !podman) args.push("--dns", options.dns ?? DEFAULT_DNS);
  if (podman)
    args.push("--userns", "keep-id:uid=1000,gid=1000", "--user", "1000:1000");
  if (podman && checkout)
    args.push(
      "--env",
      "GIT_CONFIG_COUNT=1",
      "--env",
      "GIT_CONFIG_KEY_0=safe.directory",
      "--env",
      `GIT_CONFIG_VALUE_0=${checkout}`,
    );
  if (!options.rex) args.push("--env", "HC_SOCKET=/tmp/agent-hc.sock");
  if (agyAuth) args.push("--env", "AGY_CLI_FORCE_FILE_TOKEN_STORAGE=true");
  if (podman || nested)
    args.push("--env", `PNPM_HOME=${home}/.local/share/pnpm`);
  if (nested) {
    if (podman)
      args.push(
        "--device",
        "/dev/net/tun",
        "--security-opt",
        "unmask=/proc/*",
        "--env",
        "STORAGE_DRIVER=vfs",
        "--env",
        `TMPDIR=${NESTED_RUNTIME}`,
        "--tmpfs",
        NESTED_RUNTIME,
      );
    else
      args.push(
        "--user",
        "1000:1000",
        "--masked-path",
        "NONE",
        "--read-only-path",
        "NONE",
        "--tmpfs",
        NESTED_RUNTIME,
      );
    args.push(
      "--env",
      `XDG_RUNTIME_DIR=${NESTED_RUNTIME}`,
      "--env",
      `CONTAINERS_CONF_OVERRIDE=${NESTED_HOME}/.config/containers/containers.conf`,
    );
  }
  for (const port of options.publish ?? [])
    args.push("--publish", `127.0.0.1:${port}`);
  if (options.rm) args.push("--rm");
  args.push("--env", `CODEX_HOME=${codex}`);
  for (const [key, value] of Object.entries(identity))
    args.push("--env", `${key}=${value}`);
  console.error(`Starting ${name}; host mounts:`);
  for (const [target, { source, readonly }] of mounts) {
    if (/[:,\n]/.test(source) || /[:,\n]/.test(target))
      throw new Error(`Unsupported mount path delimiter: ${source}`);
    args.push("--volume", `${source}:${target}${readonly ? ":ro" : ""}`);
    console.error(`  ${readonly ? "ro" : "rw"} ${source} -> ${target}`);
  }
  if (sharedCodex) {
    console.error(
      "  Codex auth is read-only: refresh/login cannot save credentials. If auth fails, renew host login and restart a persistent sandbox. With --rm, export work and save a verified handoff before stopping, then recreate it: stopping deletes guest files. Or use a sandbox without --mount-codex-auth for guest-local login. See README authentication limitations.",
    );
  }
  if (podman) ensureRootlessPodman();
  else ensureContainerService(container);
  const profile = options.agent ?? "base";
  const image = options.image ?? defaultImage(profile);
  if (
    options.image === undefined &&
    !(podman ? hasPodmanImage(image) : hasLocalImage(container, image))
  ) {
    console.error(
      `Building missing image ${image}. The first launch may take a few minutes.`,
    );
    try {
      buildImage({ engine, profile, dns: options.dns }, prepareBuild(2), 2);
    } catch (cause) {
      throw Object.assign(
        new Error(
          `Could not build ${image}. Run \`agent-sandbox build --profile ${profile}\` for details.`,
          { cause },
        ),
        { exitCode: failureExitCode(cause) },
      );
    }
  }
  const rex = options.rex ? createRexSession(name) : undefined;
  if (rex) {
    labels[REX_SESSION_LABEL] = rex.rex_session;
    labels[REX_SERVER_LABEL] = rex.rex_server;
    labels[REX_LOGIN_LABEL] =
      [
        ...(sharedCodex ? ["Host Codex login (read-only mount)"] : []),
        ...(agyAuth ? ["Copied Antigravity login"] : []),
        ...(fileAgent ? [`Imported ${fileAgent} login`] : []),
      ].join(", ") || "Guest only";
    if (options.rm) labels[REX_AUTO_REMOVE_LABEL] = "true";
  } else if (!podman || options.herdr) {
    labels[CORE_LABEL] =
      options["hc-session"] ?? process.env.HC_SESSION ?? "default";
    labels[CORE_SOCKET_LABEL] = options["hc-session"]
      ? ""
      : (process.env.HC_SOCKET ?? "");
    if (podman) labels[PODMAN_LABEL] = container;
    else labels[VIA_LABEL] = hcTransport(name, container);
    labels[SPACE_LABEL] = options.herdr ? `sp${randomUUID().slice(0, 8)}` : "";
    labels[TAB_LABEL] = "";
  }
  for (const [key, value] of Object.entries(labels))
    args.push("--label", `${key}=${value}`);
  let target: string | undefined;
  try {
    if (podman) {
      try {
        target = guest(...args, "--", image).trim();
      } catch (error) {
        if (nested && !existsSync("/dev/net/tun"))
          console.error(
            "Nested Podman needs /dev/net/tun. Use --no-nested-containers to run without it.",
          );
        throw error;
      }
      guest("start", target);
    } else {
      guest(...args, image);
      target = name;
    }
    const directories = [home, workdir, CODEX_SQLITE_HOME];
    if (options.agent === "codex" || sharedCodex) directories.push(codex);
    if (podman || nested) {
      const targets = [...mounts.keys()];
      prepareDirectories(
        target,
        nested,
        directories.filter(
          (path) => !targets.some((mount) => inside(path, mount)),
        ),
      );
    } else guest("exec", target, "mkdir", "-p", ...directories);
    if (agyAuth) importLoginFile(engine, target, home, "agy", agyAuth);
    if (fileAgent && loginFile)
      importLoginFile(engine, target, home, fileAgent, loginFile.contents);
    if (!podman && checkout)
      guest(
        "exec",
        name,
        "git",
        "config",
        "--global",
        "--add",
        "safe.directory",
        checkout,
      );
    registerSandbox(name, target, labels);
  } catch (error) {
    try {
      if (target) removeGuest(target, true);
    } catch {
      console.error(`Could not remove guest ${target} after startup failed`);
    }
    try {
      if (rex) deleteRexSession(rex);
    } catch {
      console.error(
        `Could not remove Rex session ${rex?.rex_session} after startup failed`,
      );
    }
    throw error;
  }
  return { id: target, labels };
}

function removeGuest(id: string, cleanup = false) {
  if (podman) guest("rm", "--force", ...(cleanup ? ["--ignore"] : []), id);
  else guest("delete", "--force", id);
}

export function stop(name: string, remove = false): void {
  if (podman) ensureRootlessPodman();
  const { id, labels, autoRemove } = inspectSandbox(name);
  // Keep the Core session and socket labels available if cleanup needs a retry.
  if (podman && labels[HERDR_LABEL] === "true")
    unregisterSandbox(name, id, labels);
  try {
    const rex = rexSession(labels);
    if (rex) {
      if (remove || labels[REX_AUTO_REMOVE_LABEL] === "true")
        deleteRexSession(rex);
    } else if (
      !podman &&
      (labels[HERDR_LABEL] === "true" || labels[LEGACY_LABEL] === "true")
    ) {
      unregisterSandbox(name, id, labels);
    }
  } finally {
    if (remove) removeGuest(id, autoRemove);
    else {
      guest("stop", id);
      // Some Podman versions leave --rm guests stopped. Cleanup may also win the race.
      if (autoRemove) guest("rm", "--ignore", id);
    }
  }
}

async function foreground(argv: string[], json = false): Promise<number> {
  return await new Promise((done, reject) => {
    const child = spawn(engine, engineArgs(engine, argv), {
      stdio: json ? ["inherit", 2, 2] : "inherit",
    });
    const interrupt = () => child.kill("SIGTERM");
    process.on("SIGINT", interrupt);
    process.on("SIGTERM", interrupt);
    child.once("error", reject);
    child.once("close", (code) => {
      process.off("SIGINT", interrupt);
      process.off("SIGTERM", interrupt);
      done(code ?? 1);
    });
  });
}

async function workload(
  name: string,
  argv: string[],
  options: Options,
  custom: boolean,
  { id, labels }: Sandbox,
): Promise<{ exitCode: number; terminal?: string; rex?: RexSession }> {
  const checkout = labels[CHECKOUT_LABEL] ?? "/";
  if (options["herdr-space"]) {
    if (labels[HERDR_LABEL] !== "true")
      throw new Error("This sandbox was created without --herdr");
    const target = appTarget(name, options);
    labels[SPACE_LABEL] = target.space;
    labels[TAB_LABEL] = target.tab;
  }
  const rex = rexSession(labels);
  const execArgs = ["--workdir", checkout, id, ...argv];
  if (rex) {
    const terminal = runInRex(
      rex,
      options.terminal ?? options.agent ?? "shell",
      [executable(engine), ...engineArgs(engine, ["exec", "-it", ...execArgs])],
    );
    console.error(`Rex session: ${rex.rex_session}; terminal: ${terminal}`);
    if (!options.json) console.log(terminal);
    return { exitCode: 0, terminal, rex };
  }
  if (directWorkload(custom, options)) {
    const mode = process.stdin.isTTY && process.stdout.isTTY ? "-it" : "-i";
    return {
      exitCode: await foreground(["exec", mode, ...execArgs], options.json),
    };
  }
  const terminal =
    options.terminal ??
    (options.agent ?? "shell") + "-" + randomUUID().slice(0, 8);
  const args = [
    "run",
    "--bg",
    "--name",
    terminal,
    "--cwd",
    checkout,
    "--outlive-parent",
  ];
  const herdr = labels[HERDR_LABEL] === "true";
  const sameCore =
    herdr &&
    process.env.HC_TERMINAL_ID &&
    JSON.parse(hostHC(labels, ["server", "status"])).core.id ===
      JSON.parse(run("hc", ["server", "status"])).core.id;
  if (!sameCore) args.push("--no-parent");
  if (herdr) {
    args.push("--label", "herdr.space=" + labels[SPACE_LABEL]);
    args.push(
      "--label",
      "herdr.tab=" + (labels[TAB_LABEL] || "tb" + randomUUID().slice(0, 8)),
    );
  }
  // hc treats one whitespace-containing argument as shell text, even after --.
  const managedArgv = custom
    ? ["sh", "-c", 'exec "$@"', "agent-sandbox", ...argv]
    : argv;
  const created = JSON.parse(
    herdr
      ? runOnSandbox(name, id, labels, args, managedArgv)
      : guest("exec", id, "hc", ...args, "--", ...managedArgv),
  );
  const terminalID = herdr
    ? created.address.slice(name.length + 1)
    : created.address;
  console.error(
    `Terminal: ${terminalID}; attach with: agent-sandbox attach --name ${name} --terminal ${terminalID}`,
  );
  if (options.detach) {
    if (!options.json) console.log(terminalID);
    return { exitCode: 0, terminal: terminalID };
  }
  const code = await attach(id, terminalID);
  const result = JSON.parse(
    guest("exec", id, "hc", "get", "--json", terminalID),
  );
  return {
    exitCode: result.finished_ms !== null ? (result.exit_code ?? 1) : code,
    terminal: terminalID,
  };
}

function attach(id: string, terminal: string) {
  return foreground(["exec", "-it", id, "hc", "attach", terminal]);
}

function directWorkload(custom: boolean, options: Options): boolean {
  return custom && !options.detach && !options["herdr-space"];
}

function paletteContext(path?: string) {
  let checkout: string | undefined;
  if (path) {
    try {
      checkout = checkoutRoot(resolve(path));
    } catch {
      // The palette can open from a non-Git folder or a deleted checkout.
    }
  }
  const project = checkout
    ? basename(checkout)
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "")
    : "";
  const titles = {
    shell: "Shell",
    codex: "Codex",
    opencode: "OpenCode",
    claude: "Claude Code",
    agy: "Antigravity",
  };
  return {
    name: `${(project || "sandbox").slice(0, 23)}-${randomUUID().slice(0, 8)}`,
    checkout: checkout ?? null,
    ...(process.env.AGENT_SANDBOX_REX_PREVIEW === "1" && {
      git: gitIdentityEnvironment(checkout, {}),
      defaults: {
        cpus: defaultCpus,
        memory: defaultMemory,
        dns: podman ? "Host resolver" : DEFAULT_DNS,
        home: homedir(),
      },
    }),
    programs: (["shell", ...AGENTS] as const).map((id) => ({
      id,
      title: titles[id],
    })),
  };
}

const SKIP_PROJECT_DIRECTORIES = new Set([
  "node_modules",
  "vendor",
  "target",
  "build",
  "dist",
  "coverage",
]);

const CHECKOUT_CACHE_TTL = 24 * 60 * 60 * 1000;

function paletteCheckouts(path?: string, refresh = false) {
  const requestedRoot = path ?? homedir();
  let root: string;
  try {
    root = realpathSync(requestedRoot);
    if (!statSync(root).isDirectory()) throw new Error("Not a directory");
    accessSync(root, constants.R_OK | constants.X_OK);
  } catch {
    throw new Error(`Could not open checkout search folder: ${requestedRoot}`);
  }
  // Keep the default home scan apart from a scan of an explicit home path.
  // The default skips Library. Scan if the cache fails.
  const cache = join(
    CACHE_ROOT,
    "checkouts",
    createHash("sha256")
      .update(JSON.stringify([root, path === undefined]))
      .digest("hex") + ".json",
  );
  if (!refresh) {
    try {
      const age = Date.now() - statSync(cache).mtimeMs;
      if (age >= 0 && age < CHECKOUT_CACHE_TTL) {
        const listing = JSON.parse(readFileSync(cache, "utf8"));
        if (
          listing?.root === root &&
          Array.isArray(listing.checkouts) &&
          listing.checkouts.every(
            (entry: { path?: unknown; title?: unknown } | null) =>
              typeof entry?.path === "string" &&
              inside(entry.path, root) &&
              resolve(entry.path) === entry.path &&
              entry.title === (relative(root, entry.path) || basename(root)),
          )
        )
          return listing as {
            root: string;
            checkouts: { path: string; title: string }[];
          };
      }
    } catch {
      // Scan again if the cache is missing, bad or hard to read.
    }
  }
  const checkouts: { path: string; title: string }[] = [];
  const pending = [root];
  while (pending.length) {
    const folder = pending.pop()!;
    let entries: Dirent[];
    try {
      entries = readdirSync(folder, { withFileTypes: true });
    } catch (error) {
      if (folder === root) throw error;
      continue;
    }
    if (entries.some(({ name }) => name === ".git")) {
      try {
        repositoryMounts(folder);
        const worktrees = gitProbe(executable("git"), folder, [
          "--show-toplevel",
          "--show-superproject-working-tree",
        ]);
        // A checkout must report its own root. A submodule also reports its superproject.
        if (worktrees === `${folder}\n`)
          checkouts.push({
            path: folder,
            title: relative(root, folder) || basename(root),
          });
      } catch {
        // Skip stale worktrees and repos we cannot mount.
      }
    }
    for (const entry of entries) {
      if (
        entry.isDirectory() &&
        !entry.name.startsWith(".") &&
        !SKIP_PROJECT_DIRECTORIES.has(entry.name) &&
        !(folder === root && !path && entry.name === "Library")
      )
        pending.push(join(folder, entry.name));
    }
  }
  checkouts.sort((a, b) => a.title.localeCompare(b.title));
  const listing = { root, checkouts };
  const temporary = cache + "." + randomUUID();
  try {
    mkdirSync(dirname(cache), { recursive: true, mode: 0o700 });
    writeFileSync(temporary, JSON.stringify(listing), {
      mode: 0o600,
      flag: "wx",
    });
    renameSync(temporary, cache);
  } catch {
    try {
      rmSync(temporary, { force: true });
    } catch {
      // An unavailable cache does not affect the fresh results.
    }
  }
  return listing;
}

const textOption = { type: "string" } as const;
const flag = { type: "boolean", default: false } as const;
const optionsSpec = {
  engine: textOption,
  image: textOption,
  "mount-git": textOption,
  "project-root": textOption,
  "rex-pid": textOption,
  "development-root": textOption,
  "git-name": textOption,
  "git-email": textOption,
  home: textOption,
  name: textOption,
  cpus: textOption,
  memory: textOption,
  dns: textOption,
  profile: textOption,
  agent: textOption,
  "login-file": textOption,
  prompt: textOption,
  terminal: textOption,
  "hc-session": textOption,
  "herdr-space": textOption,
  "herdr-tab": textOption,
  herdr: flag,
  refresh: flag,
  rex: flag,
  "no-nested-containers": flag,
  "mount-codex-auth": flag,
  "copy-agy-auth": flag,
  "use-host-login": flag,
  "mount-skills": flag,
  json: flag,
  rm: flag,
  volume: {
    ...textOption,
    short: "v",
    multiple: true,
    default: [] as string[],
  },
  publish: { ...textOption, multiple: true, default: [] as string[] },
  detach: { ...flag, short: "d" },
  help: { type: "boolean", short: "h" },
  skill: { type: "boolean" },
  version: { type: "boolean", short: "V" },
} as const;

function parseFlags(args: string[]) {
  return parseArgs({ args, options: optionsSpec }).values;
}
export type Options = Partial<ReturnType<typeof parseFlags>> & {
  agent?: Agent;
  herdr: boolean;
};

// Keep literal --json in prompts, string values and --exec args.
// Do this even if parsing fails before we can return a call.
function jsonRequested(input: string[]): boolean {
  for (let index = 0; index < input.length; index++) {
    const arg = input[index];
    if (arg === "--exec" || arg === "--") break;
    if (arg === "--json") return true;
    if (arg === "--mount-git") {
      if (input[index + 1] && !input[index + 1].startsWith("-")) index++;
    } else if (
      arg === "-v" ||
      (arg.startsWith("--") &&
        optionsSpec[arg.slice(2) as keyof typeof optionsSpec]?.type ===
          "string")
    )
      index++;
  }
  return false;
}

function jsonResult(
  command: string,
  data: unknown,
  exitCode = 0,
  error?: string,
): void {
  console.log(
    JSON.stringify({
      command,
      ok: exitCode === 0,
      exit_code: exitCode,
      data,
      ...(error ? { error: { message: error } } : {}),
    }),
  );
}

export function parseInvocation(input: string[]) {
  const args = [...input];
  let command = args.length ? "" : "help";
  if (
    [
      "build",
      "scan",
      "run",
      "start",
      "stop",
      "delete",
      "shell",
      "attach",
      "terminals",
      "status",
      "palette-context",
      "palette-checkouts",
      "palette-sandboxes",
    ].includes(args[0])
  )
    command = args.shift()!;
  if (args[0] === "exec")
    throw new Error("Use --exec COMMAND ARG... instead of an exec subcommand");
  let name: string | undefined;
  let custom: string[] | undefined;
  const flags: string[] = [];
  for (let index = 0; index < args.length; index++) {
    if (args[index] === "--exec") {
      custom = args.slice(index + 1);
      if (!custom.length) throw new Error("--exec requires a command");
      break;
    }
    if (args[index] === "--prompt") {
      if (args[index + 1] === undefined)
        throw new Error("--prompt requires text");
      flags.push(`--prompt=${args[++index]}`);
    } else if (args[index] === "--mount-git") {
      const path = args[index + 1];
      flags.push(
        `--mount-git=${path && !path.startsWith("-") ? args[++index] : "."}`,
      );
    } else flags.push(args[index]);
  }
  const values = parseFlags(flags);
  if (values.help) command = "help";
  if (values.skill) command = "skill";
  if (values.version) command = "version";
  const options = values as Options;
  const launch = ["run", "start", "shell"].includes(command);
  const info = ["help", "skill", "version"].includes(command);
  const creation = command === "run" || info;
  if (
    options["rex-pid"] !== undefined &&
    (command !== "palette-context" ||
      process.env.AGENT_SANDBOX_REX_PREVIEW !== "1")
  )
    throw new Error("--rex-pid requires a Rex palette context");
  if (options["development-root"] !== undefined) {
    if (
      command !== "run" ||
      !options["development-root"] ||
      !directory(options["development-root"])
    )
      throw new Error(
        "--development-root requires run and an existing directory",
      );
  }
  if (options["use-host-login"]) {
    if (
      command !== "run" ||
      !options.agent ||
      !(AGENTS as readonly string[]).includes(options.agent)
    )
      throw new Error("--use-host-login requires run --agent");
    if (
      (options["mount-codex-auth"] && options.agent !== "codex") ||
      (options["copy-agy-auth"] && options.agent !== "agy")
    )
      throw new Error(
        "--use-host-login cannot share another agent's credentials",
      );
    if (options.agent === "codex") options["mount-codex-auth"] = true;
    if (options.agent === "agy") options["copy-agy-auth"] = true;
    if (
      (options.agent === "claude" || options.agent === "opencode") &&
      !options["login-file"]
    )
      throw new Error(
        "--use-host-login requires --login-file for Claude Code or OpenCode; see the authentication guide",
      );
  }
  if (
    options["login-file"] !== undefined &&
    (!options["use-host-login"] ||
      !["claude", "opencode"].includes(options.agent ?? ""))
  )
    throw new Error(
      "--login-file requires --use-host-login with --agent claude or opencode",
    );
  if (
    options["copy-agy-auth"] &&
    !(command === "run" && options.agent === "agy")
  )
    throw new Error("--copy-agy-auth requires run --agent agy");
  if ((options["no-nested-containers"] || options.publish?.length) && !creation)
    throw new Error(
      "Nested containers and port publishing are chosen with run",
    );
  for (const port of options.publish ?? []) {
    if (
      !/^\d{1,5}:\d{1,5}$/.test(port) ||
      port
        .split(":")
        .some((value) => Number(value) < 1 || Number(value) > 65535)
    )
      throw new Error(
        "--publish expects HOST_PORT:GUEST_PORT with TCP ports 1-65535",
      );
  }
  if (options["mount-git"] === "")
    throw new Error("--mount-git requires a nonempty path");
  if (
    options["project-root"] !== undefined &&
    (!options["project-root"] || command !== "palette-checkouts")
  )
    throw new Error(
      "--project-root requires a directory with palette-checkouts",
    );
  if (options.refresh && command !== "palette-checkouts")
    throw new Error("--refresh is supported by palette-checkouts");
  if (!command) throw new Error("Choose a command; run agent-sandbox --help");
  if (
    ["run", "start", "stop", "delete", "shell", "attach", "terminals"].includes(
      command,
    )
  )
    name = requireName(options.name ?? "");
  if (
    options.terminal &&
    !/^[a-z0-9_-]{1,32}$/.test(options.terminal) &&
    !(command === "attach" && /^block:[0-9a-f-]{36}$/.test(options.terminal))
  )
    throw new Error(
      "--terminal must be an ID or name of 1-32 lowercase letters, digits, hyphens or underscores",
    );
  if (command === "attach" && !options.terminal)
    throw new Error(
      "attach requires --terminal; use terminals --name NAME to discover terminals",
    );
  if (
    options["hc-session"] &&
    !/^[a-zA-Z0-9_-]{1,32}$/.test(options["hc-session"])
  )
    throw new Error("Invalid --hc-session name");
  if (options["herdr-tab"] && !options["herdr-space"])
    throw new Error("--herdr-tab requires --herdr-space");
  if (options["herdr-space"] || options["hc-session"]) options.herdr = true;
  if (
    options.rex &&
    (options.herdr ||
      options["hc-session"] !== undefined ||
      options["herdr-space"] !== undefined)
  )
    throw new Error(
      "--rex and --herdr (including options that imply --herdr) are mutually exclusive",
    );
  if (command === "palette-sandboxes" && !options.rex && !options.herdr)
    throw new Error("Select --rex or --herdr for palette sandboxes");
  if (options.rex && !creation && command !== "palette-sandboxes")
    throw new Error("--rex is chosen at creation with run");
  if (options["herdr-space"] && command !== "shell")
    throw new Error(
      "--herdr-space selects a terminal's space with shell; a new sandbox gets its own machine-scoped space",
    );
  for (const key of ["git-name", "git-email"] as const) {
    const value = options[key];
    if (value !== undefined && (!value.trim() || /[\0\r\n]/.test(value)))
      throw new Error(
        "Git identity values must be nonempty single-line strings",
      );
  }
  if (
    (options["git-name"] !== undefined || options["git-email"] !== undefined) &&
    !creation
  )
    throw new Error("Git identity settings are chosen at creation with run");
  if (
    command !== "run" &&
    (options.volume?.length ||
      options["mount-codex-auth"] ||
      options["mount-skills"] ||
      options.home ||
      (options["mount-git"] !== undefined && command !== "palette-context") ||
      options.image ||
      options.cpus ||
      options.memory ||
      options.rm ||
      options["hc-session"] ||
      (options.herdr &&
        !options["herdr-space"] &&
        command !== "palette-sandboxes")) &&
    !info &&
    command !== "build" &&
    command !== "scan"
  )
    throw new Error(
      "Image, resource, mount, --rm and Herdr settings are chosen at creation with run",
    );
  if (options.detach && !launch && !info)
    throw new Error("--detach is supported by run, start and shell");
  for (const mount of options.volume ?? []) directoryMount(mount);
  if (options.agent && !(AGENTS as readonly string[]).includes(options.agent))
    throw new Error(`Unknown agent: ${options.agent}`);
  if (options.prompt !== undefined && !options.agent)
    throw new Error("--prompt requires --agent");
  if (options.prompt !== undefined && custom)
    throw new Error("--prompt cannot combine with --exec");
  if (options.json && command === "attach")
    throw new Error(
      "--json cannot attach interactively; use terminals --json to discover terminals",
    );
  if (
    options.json &&
    launch &&
    !options.rex &&
    !options.detach &&
    !directWorkload(!!custom, options)
  )
    throw new Error(
      "--json managed launches require --detach; use --exec for a foreground command",
    );
  if (!launch && custom)
    throw new Error("--exec is only supported when launching a workload");
  let argv = custom ?? ["bash"];
  if (!custom && options.agent) {
    argv =
      options.agent === "codex"
        ? [
            "codex",
            "--no-daemon",
            "--dangerously-bypass-approvals-and-sandbox",
            "-c",
            'cli_auth_credentials_store="file"',
            "-c",
            `sqlite_home="${CODEX_SQLITE_HOME}"`,
            "-c",
            "check_for_update_on_startup=false",
          ]
        : options.agent === "opencode"
          ? ["opencode", "--standalone"]
          : options.agent === "agy"
            ? ["agy", "--dangerously-skip-permissions"]
            : [options.agent];
    if (options.prompt !== undefined)
      argv.push(
        ...(options.agent === "opencode"
          ? [`--prompt=${options.prompt}`]
          : options.agent === "agy"
            ? [`--prompt-interactive=${options.prompt}`]
            : ["--", options.prompt]),
      );
  }
  return { command, options, argv, name, custom: custom !== undefined };
}

export async function main(prepareRuntime?: () => void): Promise<void> {
  const input = process.argv.slice(2);
  let command = input[0]?.startsWith("-") ? "unknown" : (input[0] ?? "help");
  try {
    if (command === "plugin-info") {
      const { values } = parseArgs({
        args: input.slice(1),
        options: { json: flag },
      });
      if (!isSea() || !PACKAGED)
        throw new Error("Use the complete Agent Sandbox release package.");
      if (
        !(process.platform === "darwin" && process.arch === "arm64") &&
        !(process.platform === "linux" && process.arch === "x64")
      )
        throw new Error(
          "Agent Sandbox requires an Apple silicon or Linux x86_64 release.",
        );
      for (const file of [
        "Dockerfile",
        "mise.toml",
        "mise.lock",
        "package.json",
        "packages/cli/image/versions.json",
      ]) {
        if (!statSync(join(ROOT, file), { throwIfNoEntry: false })?.isFile())
          throw new Error(
            `Missing release file: ${file}. Keep it beside the launcher.`,
          );
      }
      const { name, version } = JSON.parse(getAsset("package.json", "utf8"));
      const manifest = JSON.parse(
        readFileSync(join(ROOT, "package.json"), "utf8"),
      );
      if (manifest.name !== name)
        throw new Error("The release files do not belong to Agent Sandbox.");
      if (
        typeof version !== "string" ||
        !version ||
        manifest.version !== version
      )
        throw new Error(
          "The Agent Sandbox executable and release files have different versions.",
        );
      let rex: string | undefined;
      try {
        const path = realpathSync(executable("rex"));
        if (statSync(path).isFile()) rex = path;
      } catch {
        // Amber reports a missing Rex CLI separately from a missing launcher.
      }
      const info = {
        version,
        launcher: realpathSync(process.execPath),
        root: ROOT,
        platform: process.platform,
        arch: process.arch,
        rex,
      };
      if (values.json) jsonResult(command, info);
      else console.log(JSON.stringify(info));
      return;
    }
    if (command === "ui") {
      const { values } = parseArgs({
        args: input.slice(1),
        options: {
          session: { type: "string" },
          block: { type: "string" },
          json: { type: "boolean" },
          help: { type: "boolean", short: "h" },
        },
      });
      if (values.help) {
        const text = "Usage: agent-sandbox ui [--session ID] [--block ID]";
        if (values.json) jsonResult(command, { text });
        else console.log(text);
        return;
      }
      const opened = openRexControl(values.session, values.block);
      if (values.json) jsonResult(command, opened);
      else console.log(opened.block);
      return;
    }
    if (command === "rex-preview") {
      const result = rexPreview(input.slice(1));
      if (jsonRequested(input)) jsonResult(command, result);
      else console.log(JSON.stringify(result));
      return;
    }
    if (command === "register") {
      const { values, positionals } = parseArgs({
        args: input.slice(1),
        allowPositionals: true,
        options: {
          json: { type: "boolean" },
          help: { type: "boolean", short: "h" },
        },
      });
      if (values.help) {
        const text = "Usage: agent-sandbox register rex|herdr";
        if (values.json) jsonResult(command, { text });
        else console.log(text);
        return;
      }
      if (positionals.length !== 1)
        throw new Error("Use agent-sandbox register rex|herdr");
      const result = await registerIntegration(positionals[0]);
      if (values.json) jsonResult(command, result);
      else console.log(result.message);
      return;
    }
    const {
      command: selectedCommand,
      options,
      argv,
      name: existing,
      custom,
    } = parseInvocation(input);
    command = selectedCommand;
    const respond = (data: unknown, exitCode = 0) => {
      process.exitCode = exitCode;
      if (options.json) jsonResult(command, data, exitCode);
    };
    if (command === "palette-context") {
      const pane = options["rex-pid"]
        ? rexPaneProcess(options["rex-pid"])
        : undefined;
      const context = {
        ...paletteContext(options["mount-git"] ?? pane?.cwd),
        processName: pane?.name,
      };
      if (!options.json) console.log(JSON.stringify(context));
      respond(context);
      return;
    }
    if (command === "palette-checkouts") {
      const listing = paletteCheckouts(
        options["project-root"],
        options.refresh,
      );
      if (!options.json) console.log(JSON.stringify(listing));
      respond(listing);
      return;
    }
    if (command === "version") {
      const { name, version } = JSON.parse(
        readFileSync(join(ROOT, "package.json"), "utf8"),
      );
      if (!options.json) console.log(`${name} ${version}`);
      respond({ name, version });
      return;
    }
    if (command === "skill") {
      const text = readFileSync(
        join(ROOT, "skills", "agent-sandbox", "SKILL.md"),
        "utf8",
      );
      if (!options.json) process.stdout.write(text);
      respond({ text });
      return;
    }
    if (command === "help") {
      const text = `Usage: agent-sandbox COMMAND [options] [--exec COMMAND ARG...]

Commands:
  run --name NAME                  Create a sandbox and open a shell or agent
  start --name NAME                Restart a stopped sandbox
  shell --name NAME                Open another terminal
  attach --name NAME --terminal ID Reconnect to an existing terminal
  terminals --name NAME            List terminal IDs and names
  stop --name NAME                 Stop processes; keep files unless created with --rm
  delete --name NAME               Delete the sandbox and its guest files
  status                           List managed sandboxes
  register rex|herdr               Register a Rex or Herdr integration
  ui [--session ID]                Open the Agent Sandbox block in Rex
  build                            Build an image
  scan                             Scan an image for vulnerabilities and secrets

Workload and output:
  --agent codex|claude|opencode|agy Select an agent; omit for Bash
  --prompt TEXT                    Initial prompt (requires --agent; not with --exec)
  --exec COMMAND ARG...            Run a literal command; consumes remaining arguments
  --terminal ID_OR_NAME            Name or select a terminal
  -d, --detach                     Return without attaching
  --json                           Result on stdout; logs and workload output on stderr
  --skill                          Print agent guidance
  -V, --version                    Print the CLI version

Host sharing (run only; opt-in):
  --mount-git [PATH]                Share checkout and Git metadata read/write
  --git-name NAME                   Override Git author and committer name
  --git-email EMAIL                 Override Git author and committer email
  --use-host-login                 Reuse the selected agent's host login
  --login-file PATH                Private Claude or OpenCode login file (requires --use-host-login)
  --mount-codex-auth               Mount host Codex auth.json read-only
  --copy-agy-auth                  Copy host Antigravity login
  --mount-skills                   Share host agent skills read-only
  -v, --volume SOURCE:TARGET:ro|rw Share a directory at an absolute guest path (repeatable)

Resources (run only):
  --rm                             Delete the sandbox on stop
  --cpus N                         CPU count (default: 4)
  --memory SIZE                    RAM (default: 4G)
  --home PATH                      Host state and skills source
  --publish HOST_PORT:GUEST_PORT   Forward host loopback TCP (repeatable)
  --no-nested-containers           Disable guest Podman setup

Integrations:
  --rex                            Open a local Rex session
  --herdr                          Register with host hc and open in Herdr
  --hc-session NAME                Select host hc core (implies --herdr)
  --herdr-space ID [--herdr-tab ID] Select a space/tab with shell

Images:
  --image TAG                      Use a custom image tag
  --dns IP                         DNS resolver (Apple Container or Podman)
  --engine container|podman|docker Build or scan runtime
  --profile base|codex|claude|opencode|agy  Build or scan profile

Notes:
  Workloads attach by default. Exiting or detaching leaves the sandbox running.
  --mount-git defaults to the current checkout and starts at its root.
  Without --mount-git, workloads start in /workspace.
  Choose either --rex or --herdr at creation.
  Put launcher options before --exec. Use a shell for shell syntax.
  Managed JSON launches require --detach, except run --rex. Attach is interactive.
  For hc supervision, launch from its host terminal with --detach --prompt.`;
      if (!options.json) console.log(text);
      respond({ text });
      return;
    }
    const imageCommand = command === "build" || command === "scan";
    const selected = selectEngine(options.engine, imageCommand);
    if (
      !podman ||
      imageCommand ||
      (command === "run" && options.image === undefined)
    )
      prepareRuntime?.();
    if (command === "stop" || command === "delete") {
      stop(existing!, command === "delete");
      respond({ name: existing });
      return;
    }
    if (selected === "podman" && command !== "run") ensureRootlessPodman();
    if (imageCommand) {
      const profile = options.profile ?? "base";
      const image =
        options.image ??
        defaultImage(command === "scan" ? (options.agent ?? profile) : profile);
      if (command === "scan") {
        const report = scanImage(selected, image, options.json);
        respond({ engine: selected, image, report });
      } else {
        const stdout = options.json ? 2 : 1;
        buildImage(
          { ...options, engine: selected },
          prepareBuild(stdout),
          stdout,
        );
        respond({ engine: selected, profile, image });
      }
      return;
    }
    if (command === "status" || command === "palette-sandboxes") {
      const palette = command === "palette-sandboxes";
      const rexPreview =
        palette && options.rex && process.env.AGENT_SANDBOX_REX_PREVIEW === "1";
      const rexHost = rexPreview ? process.env.REX_SERVER : undefined;
      if (rexPreview && !rexHost?.startsWith("unix:///"))
        throw new Error("Select a local Rex server");
      if (palette && !podman) ensureContainerService(executable("container"));
      const sandboxes: {
        name: string;
        state: string;
        inspectSession?: string;
      }[] = [];
      for (const { name: id, labels, state } of listGuests()) {
        if (!id || !isManaged(labels)) continue;
        if (
          palette &&
          !(options.rex ? rexSession(labels) : labels[HERDR_LABEL] === "true")
        )
          continue;
        if (rexHost && labels[REX_SERVER_LABEL] !== rexHost) continue;
        sandboxes.push({
          name: id,
          state,
          inspectSession:
            rexPreview && podman ? labels[REX_SESSION_LABEL] : undefined,
        });
        if (!options.json) console.log(`${id}\t${state}`);
      }
      respond({ sandboxes });
      return;
    }
    const name = existing!;
    if (command === "start" && !podman)
      ensureContainerService(executable(engine));
    const current = command === "run" ? undefined : inspectSandbox(name);
    const rex = current && rexSession(current.labels);
    if (command === "terminals") {
      const text = rex
        ? listRexBlocks(rex)
        : guest("exec", current!.id, "hc", "ls", "--all", "--json");
      if (!options.json) process.stdout.write(text);
      respond({ ...JSON.parse(text), ...rex, name });
      return;
    }
    if (command === "attach" && rex)
      throw new Error(
        `Open Rex session ${rex.rex_session} in the Rex app to interact with this terminal`,
      );
    if (
      !options.rex &&
      !rex &&
      !options.detach &&
      !directWorkload(custom, options) &&
      (!process.stdin.isTTY || !process.stdout.isTTY)
    )
      throw new Error(
        "Interactive terminals require a TTY; use --detach or --exec for scripts and pipes",
      );
    const sandbox = current ?? createSandbox(options);
    if (command === "attach") {
      process.exitCode = await attach(sandbox.id, options.terminal!);
      return;
    }
    if (command === "start") {
      guest("start", sandbox.id);
      if (sandbox.labels[NESTED_LABEL] === "true")
        prepareDirectories(sandbox.id, true);
      registerSandbox(name, sandbox.id, sandbox.labels);
    }
    const result = await workload(name, argv, options, custom, sandbox);
    respond(
      {
        name,
        detached: !!(result.rex || options.detach),
        ...result.rex,
        ...(result.terminal
          ? {
              terminal: result.terminal,
              address: result.rex
                ? result.terminal
                : `${name}/${result.terminal}`,
            }
          : {}),
      },
      result.exitCode,
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const exitCode = failureExitCode(error);
    if (jsonRequested(input)) {
      const data =
        error && typeof error === "object" && "report" in error
          ? { report: error.report }
          : null;
      jsonResult(command, data, exitCode, message);
    } else console.error(message);
    process.exitCode = exitCode;
  }
}

if (
  !isSea() &&
  process.argv[1] &&
  existsSync(process.argv[1]) &&
  pathToFileURL(realpathSync(process.argv[1])).href === import.meta.url
) {
  main().catch((error: Error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
