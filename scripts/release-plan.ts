import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";

function versionParts(version: string): bigint[] {
  assert.match(
    version,
    /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/,
    "Expected a stable version in package.json",
  );
  return version.split(".").map(BigInt);
}

export function releasePlan(before: string | undefined, after: string) {
  const next = versionParts(after);
  if (before !== undefined) {
    const previous = versionParts(before);
    const firstChange = next.findIndex(
      (part, index) => part !== previous[index],
    );
    if (firstChange === -1 || next[firstChange] < previous[firstChange]) return;
  }
  return { version: after, tag: `v${after}` };
}

export function checkNotes(notes: string) {
  assert.ok(notes.trim(), "Empty changelog entry");
}

if (import.meta.main) {
  if (process.argv.includes("--notes")) {
    checkNotes(process.env.RELEASE_NOTES ?? "");
  } else {
    const before = process.env.BEFORE_SHA ?? "";
    assert.match(
      before,
      /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/,
      "Expected the comparison commit SHA",
    );
    const file = process.env.VERSION_FILE ?? "package.json";
    const readVersion = (contents: string): string => {
      const version = file.endsWith(".json")
        ? JSON.parse(contents).version
        : contents.trim();
      assert.equal(typeof version, "string", `Expected a version in ${file}`);
      return version;
    };
    const after = readVersion(readFileSync(file, "utf8"));
    versionParts(after);
    if (!/^0+$/.test(before)) {
      execFileSync("git", ["cat-file", "-e", `${before}^{commit}`]);
      const inherited = execFileSync("git", ["ls-tree", before, "--", file], {
        encoding: "utf8",
      });
      const previous = inherited.trim()
        ? readVersion(
            execFileSync("git", ["show", `${before}:${file}`], {
              encoding: "utf8",
            }),
          )
        : undefined;
      const plan = releasePlan(previous, after);
      const output = process.env.GITHUB_OUTPUT;
      assert.ok(output, "GITHUB_OUTPUT is required");
      if (plan)
        appendFileSync(output, `version=${plan.version}\ntag=${plan.tag}\n`);
    }
  }
}
