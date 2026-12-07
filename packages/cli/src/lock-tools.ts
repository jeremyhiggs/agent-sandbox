import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PROFILE_PACKAGES } from "../image/packages.ts";
import { ROOT } from "./paths.ts";

const root = join(import.meta.dirname, "..", "image");
const artifactLock = join(root, "artifacts.json");
function version(tool: string): string {
  const pin = process.env[`IMAGE_${tool}_VERSION`];
  if (!pin) throw new Error(`Missing IMAGE_${tool}_VERSION; run through mise`);
  return pin;
}
async function artifact(url: string, expected: string) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Artifact HTTP ${response.status}: ${url}`);
  const sha256 = createHash("sha256")
    .update(Buffer.from(await response.arrayBuffer()))
    .digest("hex");
  if (sha256 !== expected)
    throw new Error(`Artifact checksum mismatch: ${url}`);
  return { url, sha256 };
}
const pnpmVersion = version("PNPM");
const pnpmResponse = await fetch(
  `https://api.github.com/repos/pnpm/pnpm/releases/tags/v${pnpmVersion}`,
);
if (!pnpmResponse.ok)
  throw new Error(`pnpm release HTTP ${pnpmResponse.status}`);
const pnpmRelease = (await pnpmResponse.json()) as {
  assets: { name: string; digest: string | null }[];
};
const pnpm: Record<string, unknown> = { version: pnpmVersion };
for (const [arch, suffix] of [
  ["arm64", "arm64"],
  ["amd64", "x64"],
]) {
  const name = `pnpm-linux-${suffix}.tar.gz`;
  const digest = pnpmRelease.assets.find(
    (asset) => asset.name === name,
  )?.digest;
  const sha256 = digest?.match(/^sha256:([a-f0-9]{64})$/)?.[1];
  if (!sha256) throw new Error(`Missing pnpm release checksum for ${name}`);
  pnpm[arch] = await artifact(
    `https://github.com/pnpm/pnpm/releases/download/v${pnpmVersion}/${name}`,
    sha256,
  );
}

const manifestResponse = await fetch(
  `https://releases.herdr.dev/core/${version("HC")}/manifest.json`,
);
if (!manifestResponse.ok)
  throw new Error(`hc manifest HTTP ${manifestResponse.status}`);
const manifest = (await manifestResponse.json()) as {
  targets: Record<string, { url: string; sha256: string }>;
};
const lock: Record<string, unknown> = {
  ...JSON.parse(readFileSync(artifactLock, "utf8")),
  pnpm,
};
const hc: Record<string, unknown> = { version: version("HC") };
for (const [arch, triple] of [
  ["arm64", "aarch64"],
  ["amd64", "x86_64"],
]) {
  const release = manifest.targets[`linux-${triple}`];
  hc[arch] = await artifact(release.url, release.sha256);
}
lock.hc = hc;
for (const [profile, { dependency, variable }] of Object.entries(
  PROFILE_PACKAGES,
)) {
  const tools = join(root, "tools", profile);
  // Resolve afresh under the policy, without first accepting an obsolete graph
  // that a stricter cooldown may reject. Publish only a successful resolution.
  const temporary = mkdtempSync(join(tmpdir(), "agent-sandbox-lock-"));
  try {
    writeFileSync(
      join(temporary, "package.json"),
      JSON.stringify(
        {
          name: `agent-sandbox-${profile}`,
          private: true,
          dependencies: { [dependency]: version(variable) },
        },
        null,
        2,
      ) + "\n",
    );
    copyFileSync(
      join(ROOT, "pnpm-workspace.yaml"),
      join(temporary, "pnpm-workspace.yaml"),
    );
    execFileSync(
      "pnpm",
      [
        "install",
        "--lockfile-only",
        "--no-frozen-lockfile",
        "--ignore-scripts",
      ],
      { cwd: temporary, stdio: "inherit" },
    );
    mkdirSync(tools, { recursive: true });
    for (const file of ["package.json", "pnpm-lock.yaml"])
      copyFileSync(join(temporary, file), join(tools, file));
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
}
writeFileSync(artifactLock, `${JSON.stringify(lock, null, 2)}\n`);
