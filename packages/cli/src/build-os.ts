import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { AGENTS, PROFILES } from "../image/packages.ts";

import { BUILD_ARTIFACTS, CLI_DIR, PACKAGED, ROOT } from "./paths.ts";
import { engineArgs, localEngine } from "./runtime.ts";
export const DEFAULT_DNS = process.env.CONTAINER_DNS ?? "1.1.1.1";

const COMMON_IMAGE_ARGS = [
  "MISE_BASE",
  "BROWSER_SHA256_ARM64",
  "BROWSER_SHA256_AMD64",
  "PNPM_VERSION",
  "BROWSER_VERSION",
  "AGENT_BROWSER_VERSION",
  "HC_VERSION",
];
const AGENT_IMAGE_ARGS = AGENTS.map(
  (agent) => `${agent.toUpperCase()}_VERSION`,
);
const IMAGE_FILES = [
  "Dockerfile",
  ".dockerignore",
  "pnpm-workspace.yaml",
  ...[
    "apko.yaml",
    "apko.lock.json",
    "artifacts.json",
    "browser.ts",
    "check.ts",
    "install.ts",
    "packages.ts",
  ].map((file) => `packages/cli/image/${file}`),
];
function profileFiles(profile: string): string[] {
  return profile === "agy"
    ? []
    : ["package.json", "pnpm-lock.yaml"].map(
        (file) => `packages/cli/image/tools/${profile}/${file}`,
      );
}

export const IMAGE_VERSIONS = "packages/cli/image/versions.json";
export type ImageVersions = Record<string, { version: string; digest: string }>;

export function imageVersionParts(version: string): bigint[] {
  assert.match(
    version,
    /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/,
    "Expected a stable image version",
  );
  return version.split(".").map(BigInt);
}

export function imageInputDigest(profile: string): string {
  if (!(PROFILES as readonly string[]).includes(profile))
    throw new Error(`Use --profile ${PROFILES.join("|")}`);
  const files = [
    ...IMAGE_FILES,
    "packages/cli/src/build-os.ts",
    ...profileFiles("base"),
    ...(profile === "base" || profile === "agy"
      ? []
      : ["packages/cli/image/agent.ts", ...profileFiles(profile)]),
  ];
  const args = [
    ...COMMON_IMAGE_ARGS,
    ...(profile === "base" ? [] : [`${profile.toUpperCase()}_VERSION`]),
  ];
  // The generated v4 mise lock groups each tool and its platform checksums
  // below a [[tools.<name>]] heading. Fingerprint only the OS image builder.
  const apko = readFileSync(join(ROOT, "mise.lock"), "utf8")
    .split(/^\[\[tools\./m)
    .find((section) => section.startsWith("apko]]"));
  if (!apko) throw new Error("Missing apko image builder lock");
  const inputs = {
    profile,
    apko,
    args: args.map((name) => [name, process.env[`IMAGE_${name}`]]),
    files: files.map((file) => [
      file,
      createHash("sha256")
        .update(readFileSync(join(ROOT, file)))
        .digest("hex"),
    ]),
  };
  return createHash("sha256").update(JSON.stringify(inputs)).digest("hex");
}

export function parseImageVersions(text: string): ImageVersions {
  const versions = JSON.parse(text) as ImageVersions;
  assert.deepEqual(Object.keys(versions).sort(), [...PROFILES].sort());
  for (const profile of PROFILES) {
    const { version, digest } = versions[profile];
    imageVersionParts(version);
    assert.match(digest, /^[a-f0-9]{64}$/);
  }
  return versions;
}

export function imageVersions(): ImageVersions {
  return parseImageVersions(readFileSync(join(ROOT, IMAGE_VERSIONS), "utf8"));
}

export function defaultImage(profile: string): string {
  const digest = imageInputDigest(profile);
  const entry = imageVersions()[profile];
  if (entry.digest !== digest)
    throw new Error(
      `Image inputs changed for ${profile} without a version bump. Run mise run image:versions:bump.`,
    );
  return `agent-sandbox:${profile}-v${entry.version}-${process.arch}-${entry.digest}`;
}

export function hasLocalImage(container: string, image: string): boolean {
  try {
    execFileSync(container, ["image", "inspect", image], {
      encoding: "utf8",
      stdio: ["ignore", "ignore", "pipe"],
    });
    return true;
  } catch (error) {
    const { stderr } = error as { stderr?: string };
    if (stderr?.includes("image not found:")) return false;
    throw error;
  }
}

export function prepareBuild(stdout: 1 | 2 = 1): string {
  execFileSync("node", [join(CLI_DIR, "src", "check-locks.ts")], {
    stdio: ["inherit", stdout, 2],
  });
  return buildOS(stdout);
}

export function buildImage(
  options: { engine?: string; profile?: string; image?: string; dns?: string },
  osArchive: string,
  stdout: 1 | 2 = 1,
): void {
  const engine = options.engine ?? localEngine();
  const variant = options.profile ?? "base";
  if (!(PROFILES as readonly string[]).includes(variant))
    throw new Error(`Use --profile ${PROFILES.join("|")}`);
  const args = [
    "build",
    "--build-arg",
    `OS_ARCHIVE=${osArchive}`,
    "--pull",
    "--tag",
    options.image ?? defaultImage(variant),
    "--target",
    variant,
  ];
  for (const name of [...COMMON_IMAGE_ARGS, ...AGENT_IMAGE_ARGS]) {
    const value = process.env[`IMAGE_${name}`];
    if (!value) throw new Error(`Missing IMAGE_${name}; run through mise`);
    args.push("--build-arg", `${name}=${value}`);
  }
  if (engine === "container") args.push("--dns", options.dns ?? DEFAULT_DNS);
  else if (engine === "podman" && options.dns) args.push("--dns", options.dns);
  else if (options.dns)
    throw new Error("Build --dns requires Apple Container or Podman");
  const build = (context: string) =>
    execFileSync(
      engine,
      engineArgs(engine, [
        ...args,
        ...(engine === "podman"
          ? ["--ignorefile", join(context, ".dockerignore")]
          : []),
        context,
      ]),
      {
        stdio: ["inherit", stdout, 2],
      },
    );
  if (!PACKAGED) {
    build(ROOT);
    return;
  }
  // Mise owns the release folder. Give the build only the shipped inputs
  // and the new OS archive. Do not share the workspace or writable cache.
  const context = mkdtempSync(join(tmpdir(), "agent-sandbox-build-"));
  try {
    for (const file of [
      ...IMAGE_FILES,
      "mise.toml",
      "packages/cli/image/agent.ts",
      ...PROFILES.flatMap(profileFiles),
    ]) {
      const target = join(context, file);
      mkdirSync(dirname(target), { recursive: true });
      copyFileSync(join(ROOT, file), target);
    }
    const archive = join(context, osArchive);
    mkdirSync(dirname(archive), { recursive: true });
    copyFileSync(join(BUILD_ARTIFACTS, basename(osArchive)), archive);
    build(context);
  } finally {
    rmSync(context, { force: true, recursive: true });
  }
}

export function buildOS(stdout: 1 | 2 = 1): string {
  const arch =
    process.arch === "arm64"
      ? "arm64"
      : process.arch === "x64"
        ? "amd64"
        : undefined;
  assert.ok(arch, "Unsupported build host architecture");
  const output = mkdtempSync(join(tmpdir(), "agent-os-"));
  const sbom = join(BUILD_ARTIFACTS, "apko", "sbom", arch, basename(output));
  mkdirSync(sbom, { recursive: true });
  try {
    execFileSync(
      "apko",
      [
        "build",
        "--arch",
        arch,
        "--lockfile",
        "packages/cli/image/apko.lock.json",
        "--vcs=false",
        "--sbom-path",
        sbom,
        "packages/cli/image/apko.yaml",
        "agent-sandbox:os",
        output,
      ],
      { cwd: ROOT, stdio: ["inherit", stdout, 2] },
    );
    function blob(digest: string): string {
      assert.match(digest, /^sha256:[a-f0-9]{64}$/);
      return join(output, "blobs", "sha256", digest.slice(7));
    }
    let manifest = JSON.parse(readFileSync(join(output, "index.json"), "utf8"));
    while (manifest.manifests) {
      assert.equal(
        manifest.manifests.length,
        1,
        "Expected one architecture in the apko output",
      );
      manifest = JSON.parse(
        readFileSync(blob(manifest.manifests[0].digest), "utf8"),
      );
    }
    assert.equal(
      manifest.layers.length,
      1,
      "The apko OS recipe must produce one layer",
    );
    const layer = manifest.layers[0];
    assert.equal(
      layer.mediaType,
      "application/vnd.oci.image.layer.v1.tar+gzip",
    );
    const source = blob(layer.digest);
    const archive = `.artifacts/os-${arch}-${layer.digest.slice(7)}.tar.gz`;
    const destination = join(BUILD_ARTIFACTS, basename(archive));
    const staging = destination + "." + basename(output) + ".tmp";
    try {
      copyFileSync(source, staging);
      renameSync(staging, destination);
    } finally {
      rmSync(staging, { force: true });
    }
    return archive;
  } finally {
    rmSync(output, { recursive: true, force: true });
  }
}
