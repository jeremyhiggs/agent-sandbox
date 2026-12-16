import assert from "node:assert/strict";
import { test } from "node:test";
import { PROFILES } from "../packages/cli/image/packages.ts";
import { checkVersionChanges } from "../scripts/image-versions.ts";

function versions() {
  return Object.fromEntries(
    PROFILES.map((profile) => [
      profile,
      { version: "1.9.9", digest: "a".repeat(64) },
    ]),
  );
}

test("changing a profile fingerprint without its own version bump fails", () => {
  const previous = versions();
  const current = versions();
  current.codex.digest = "b".repeat(64);
  current.base.version = "1.10.0";
  assert.throws(
    () => checkVersionChanges(previous, current),
    /Image codex: build inputs changed without increasing version 1\.9\.9/,
  );
  current.codex.version = "1.10.0";
  assert.doesNotThrow(() => checkVersionChanges(previous, current));
});

test("profile versions cannot decrease even when inputs are unchanged", () => {
  const previous = versions();
  const current = versions();
  current.base.version = "1.8.9";
  assert.throws(() => checkVersionChanges(previous, current), /Image base/);
});
