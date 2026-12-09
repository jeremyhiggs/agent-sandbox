import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ROOT } from "../packages/cli/src/paths.ts";
import { checkNotes, releasePlan } from "../scripts/release-plan.ts";

test("only a strict stable version increase requests a release", () => {
  assert.equal(releasePlan("0.2.0", "0.2.0"), undefined);
  assert.equal(releasePlan("0.10.0", "0.9.9"), undefined);
  assert.deepEqual(releasePlan("0.2.9", "0.2.10"), {
    version: "0.2.10",
    tag: "v0.2.10",
  });
  assert.deepEqual(releasePlan(undefined, "0.1.0"), {
    version: "0.1.0",
    tag: "v0.1.0",
  });
  assert.throws(
    () => releasePlan("0.2.0", "0.3.0-rc.1"),
    /Expected a stable version/,
  );
  assert.throws(
    () => releasePlan("invalid", "0.3.0"),
    /Expected a stable version/,
  );
});

test("release detection compares package.json at the requested Git baseline", () => {
  const root = mkdtempSync(join(tmpdir(), "sandbox-release-plan-"));
  try {
    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
    git("init", "-q");
    const file = join(root, "package.json");
    const output = join(root, "output");
    const commit = () =>
      git(
        "-c",
        "user.name=Fixture",
        "-c",
        "user.email=fixture@example.invalid",
        "-c",
        "commit.gpgsign=false",
        "commit-tree",
        git("write-tree"),
        "-m",
        "fixture",
      );
    const empty = commit();
    writeFileSync(file, '{"version":"0.1.0"}');
    git("add", "package.json");
    const previous = commit();
    const detect = (base: string) => {
      writeFileSync(output, "");
      return spawnSync(
        process.execPath,
        [join(ROOT, "scripts/release-plan.ts")],
        {
          cwd: root,
          encoding: "utf8",
          env: {
            ...process.env,
            BEFORE_SHA: base,
            VERSION_FILE: "package.json",
            GITHUB_OUTPUT: output,
          },
        },
      );
    };
    writeFileSync(file, '{"version":"0.10.0"}');
    for (const base of [previous, empty]) {
      const result = detect(base);
      assert.equal(result.status, 0, result.stderr);
      assert.equal(
        readFileSync(output, "utf8"),
        "version=0.10.0\ntag=v0.10.0\n",
      );
    }
    assert.equal(detect("0".repeat(40)).status, 0);
    assert.equal(readFileSync(output, "utf8"), "");
    assert.notEqual(detect(previous.slice(0, 8)).status, 0);
    assert.notEqual(detect("f".repeat(40)).status, 0);
    writeFileSync(file, "{}");
    git("add", "package.json");
    const malformed = commit();
    writeFileSync(file, '{"version":"0.10.0"}');
    assert.notEqual(detect(malformed).status, 0);
    assert.equal(readFileSync(output, "utf8"), "");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("release notes must not be empty or whitespace", () => {
  assert.throws(() => checkNotes("  \n\t"), /Empty changelog entry/);
  assert.doesNotThrow(() => checkNotes("- Fix the release job."));
});

test("a retry verifies an existing immutable release without replacing its tested assets", () => {
  const root = mkdtempSync(join(tmpdir(), "sandbox-release-retry-"));
  try {
    const dist = join(root, ".artifacts", "release");
    const published = join(root, "published");
    const bin = join(root, "bin");
    for (const dir of [dist, published, bin])
      mkdirSync(dir, { recursive: true });
    const sha = "a".repeat(40);
    const asset = "agent-sandbox-1.2.3-macos-arm64.tar.gz";
    const createAsset = (dir: string, contents: string) => {
      writeFileSync(join(dir, asset), contents);
      writeFileSync(
        join(dir, "SHA256SUMS"),
        `${createHash("sha256").update(contents).digest("hex")}  ${asset}\n`,
      );
    };
    createAsset(dist, "new runner archive bytes");
    createAsset(published, "already tested and published archive bytes");
    const output = join(root, "output");
    writeFileSync(
      join(bin, "gh"),
      `#!/bin/sh
case "$*" in
  *"/git/ref/tags/"*)
    case "$SCENARIO" in
      new) echo 'gh: Not Found (HTTP 404)' >&2; exit 1 ;;
      tag-forbidden) echo 'gh: Forbidden (HTTP 403)' >&2; exit 1 ;;
      *) echo '{}' ;;
    esac ;;
  *"--method POST"*) [ "$SCENARIO" = new ] ;;
  *"/commits/"*)
    if [ "$SCENARIO" = wrong-tag ]; then echo wrong; else echo "$GITHUB_SHA"; fi ;;
  *"/releases/tags/"*)
    case "$SCENARIO" in
      new) echo 'gh: Not Found (HTTP 404)' >&2; exit 1 ;;
      draft|immutable) echo "$SCENARIO" ;;
      mutable) echo published ;;
      forbidden) echo 'gh: Forbidden (HTTP 403)' >&2; exit 1 ;;
      *) exit 2 ;;
    esac ;;
  'release view'*) [ "$SCENARIO" = immutable ] && echo true || echo false ;;
  'release download'*) while [ "$1" != --dir ]; do shift; done; cp "$PUBLISHED_FIXTURE"/* "$2/" ;;
  *) exit 2 ;;
esac
`,
      { mode: 0o755 },
    );
    const invoke = (
      command: string,
      scenario: string,
      override: NodeJS.ProcessEnv = {},
    ) => {
      writeFileSync(output, "");
      return spawnSync(
        "/bin/bash",
        [join(ROOT, "scripts/publish-release.sh"), command],
        {
          cwd: root,
          encoding: "utf8",
          env: {
            ...process.env,
            PATH: `${bin}:${process.env.PATH}`,
            GITHUB_SHA: sha,
            GITHUB_REPOSITORY: "fixture/agent-sandbox",
            GITHUB_EVENT_NAME: "push",
            GITHUB_REF: "refs/heads/main",
            GITHUB_OUTPUT: output,
            RELEASE_TAG: "v1.2.3",
            PUBLISHED_FIXTURE: published,
            SCENARIO: scenario,
            ...override,
          },
        },
      );
    };
    for (const scenario of ["new", "draft"]) {
      const result = invoke("prepare", scenario);
      assert.equal(result.status, 0, result.stderr);
      assert.equal(readFileSync(output, "utf8"), "publish=true\n");
    }
    const prepared = invoke("prepare", "immutable");
    assert.equal(prepared.status, 0, prepared.stderr);
    assert.equal(readFileSync(output, "utf8"), "");
    for (const scenario of [
      "wrong-tag",
      "mutable",
      "forbidden",
      "tag-forbidden",
    ]) {
      assert.notEqual(invoke("prepare", scenario).status, 0, scenario);
      assert.equal(readFileSync(output, "utf8"), "");
    }
    for (const override of [
      { GITHUB_EVENT_NAME: "pull_request" },
      { GITHUB_REF: "refs/heads/feature" },
      { RELEASE_TAG: "invalid" },
    ]) {
      assert.notEqual(invoke("prepare", "new", override).status, 0);
      assert.equal(readFileSync(output, "utf8"), "");
    }
    const retry = invoke("verify", "immutable");
    assert.equal(retry.status, 0, retry.stderr);
    assert.notEqual(invoke("verify", "draft").status, 0);
    assert.notEqual(
      invoke("verify", "immutable", { PUBLISHED_NOW: "true" }).status,
      0,
    );
    createAsset(published, "new runner archive bytes");
    assert.equal(
      invoke("verify", "immutable", { PUBLISHED_NOW: "true" }).status,
      0,
    );
    writeFileSync(join(published, asset), "corrupted archive");
    assert.notEqual(invoke("verify", "immutable").status, 0);
    writeFileSync(join(dist, asset), "corrupted archive");
    assert.notEqual(invoke("prepare", "new").status, 0);
    assert.equal(readFileSync(output, "utf8"), "");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
