import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PROFILES } from "../packages/cli/image/packages.ts";
import {
  IMAGE_VERSIONS,
  type ImageVersions,
  imageInputDigest,
  imageVersionParts,
  parseImageVersions,
} from "../packages/cli/src/build-os.ts";
import { ROOT } from "../packages/cli/src/paths.ts";

export function checkVersionChanges(
  previous: ImageVersions,
  current: ImageVersions,
): void {
  for (const profile of PROFILES) {
    const before = previous[profile],
      after = current[profile];
    const beforeParts = imageVersionParts(before.version);
    const afterParts = imageVersionParts(after.version);
    const change = afterParts.findIndex(
      (part, index) => part !== beforeParts[index],
    );
    if (
      (change !== -1 && afterParts[change] < beforeParts[change]) ||
      (before.digest !== after.digest && change === -1)
    )
      throw new Error(
        `Image ${profile}: build inputs changed without increasing version ${before.version}`,
      );
  }
}

function nextPatch(version: string): string {
  const [major, minor, patch] = imageVersionParts(version);
  return `${major}.${minor}.${patch + 1n}`;
}

if (import.meta.main) {
  const file = join(ROOT, IMAGE_VERSIONS);
  const versions = existsSync(file)
    ? parseImageVersions(readFileSync(file, "utf8"))
    : undefined;
  if (process.argv.includes("--bump")) {
    const current = Object.fromEntries(
      PROFILES.map((profile) => {
        const digest = imageInputDigest(profile);
        const previous = versions?.[profile];
        return [
          profile,
          {
            digest,
            version: previous
              ? previous.digest === digest
                ? previous.version
                : nextPatch(previous.version)
              : "1.0.0",
          },
        ];
      }).sort(([left], [right]) => String(left).localeCompare(String(right))),
    ) as ImageVersions;
    writeFileSync(file, JSON.stringify(current, null, 2) + "\n");
    for (const profile of PROFILES) {
      if (current[profile].version !== versions?.[profile].version)
        console.log(`${profile}: v${current[profile].version}`);
    }
  } else {
    if (!versions)
      throw new Error(
        "Missing image versions. Run mise run image:versions:bump.",
      );
    for (const profile of PROFILES)
      if (versions[profile].digest !== imageInputDigest(profile))
        throw new Error(
          `Image inputs changed for ${profile} without a version bump. Run mise run image:versions:bump.`,
        );
    // Verify against the base commit as well as the working tree: changing both
    // the fingerprint and a lock in the same PR cannot evade the bump rule.
    const base = process.env.IMAGE_VERSION_BASE || "HEAD";
    if (base !== "0".repeat(40)) {
      execFileSync("git", ["rev-parse", "--verify", `${base}^{commit}`], {
        cwd: ROOT,
        stdio: "ignore",
      });
      const ref = `${base}:${IMAGE_VERSIONS}`;
      const inherited = execFileSync(
        "git",
        ["ls-tree", base, "--", IMAGE_VERSIONS],
        {
          cwd: ROOT,
          encoding: "utf8",
        },
      );
      if (inherited.trim()) {
        const before = execFileSync("git", ["show", ref], {
          cwd: ROOT,
          encoding: "utf8",
        });
        checkVersionChanges(parseImageVersions(before), versions);
      }
    }
    console.log("Image input fingerprints and profile versions agree.");
  }
}
