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
      return spawnSync("/bin/bash", [join(ROOT, "scripts/release-plan.sh")], {
        cwd: root,
        encoding: "utf8",
        env: {
          ...process.env,
          BEFORE_SHA: base,
          VERSION_FILE: "package.json",
          GITHUB_OUTPUT: output,
        },
      });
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
    for (const version of ["0.1.0", "0.0.9"]) {
      writeFileSync(file, JSON.stringify({ version }));
      assert.equal(detect(previous).status, 0);
      assert.equal(readFileSync(output, "utf8"), "");
    }
    writeFileSync(file, '{"version":"0.10.0-rc.1"}');
    assert.notEqual(detect(previous).status, 0);
    writeFileSync(file, '{"version":"0.10.0"}');
    for (const length of [40, 64]) {
      assert.equal(detect("0".repeat(length)).status, 0);
      assert.equal(readFileSync(output, "utf8"), "");
    }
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
  const check = (notes: string) =>
    spawnSync("/bin/bash", [join(ROOT, "scripts/release-plan.sh"), "notes"], {
      env: { ...process.env, RELEASE_NOTES: notes },
    });
  assert.notEqual(check("  \n\t").status, 0);
  assert.equal(check("- Fix the release job.").status, 0);
});

test("a retry verifies an existing immutable release without replacing its tested assets", () => {
  const root = mkdtempSync(join(tmpdir(), "sandbox-release-retry-"));
  try {
    const dist = join(root, ".artifacts", "release");
    const published = join(root, "published");
    const bin = join(root, "bin");
    for (const dir of [dist, published, bin])
      mkdirSync(dir, { recursive: true });
    const remote = join(root, "remote.git");
    const gitEnv = {
      ...process.env,
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_NOSYSTEM: "1",
    };
    const git = (...args: string[]) =>
      execFileSync("git", args, {
        cwd: root,
        encoding: "utf8",
        env: gitEnv,
      }).trim();
    git("init", "-q");
    git("init", "--bare", "-q", remote);
    git("remote", "add", "origin", remote);
    const fixtureCommit = (message: string) =>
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
        message,
      );
    const sha = fixtureCommit("release");
    const other = fixtureCommit("other commit");
    const targets = ["linux-x64", "macos-arm64"];
    const archive = (target: string) => `agent-sandbox-1.2.3-${target}.tar.gz`;
    const tested = (target: string) =>
      join(root, ".artifacts", "tested", "agent-sandbox-" + target);
    function createAssets(contents: string, fresh = false) {
      let manifest = "";
      for (const target of targets) {
        const dir = fresh ? tested(target) : published;
        mkdirSync(dir, { recursive: true });
        const bytes = contents + target;
        const asset = archive(target);
        writeFileSync(join(dir, asset), bytes);
        const line = `${createHash("sha256").update(bytes).digest("hex")}  ${asset}\n`;
        if (fresh) writeFileSync(join(dir, "SHA256SUMS"), line);
        manifest += line;
      }
      if (!fresh) writeFileSync(join(published, "SHA256SUMS"), manifest);
      return manifest;
    }
    const expected = createAssets("new runner archive bytes", true);
    createAssets("previous release");
    const output = join(root, "output");
    writeFileSync(
      join(bin, "gh"),
      `#!/bin/sh
case "$*" in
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
  'release verify'*) [ "$SCENARIO" = immutable ] ;;
  'release view'*) case "$SCENARIO" in immutable|attestation-failed) echo true ;; *) echo false ;; esac ;;
  'release download'*)
    while [ "$1" != --dir ]; do shift; done
    dest=$2
    shift 2
    while [ "$#" -gt 0 ]; do
      [ "$1" = --pattern ] || exit 2
      cp "$PUBLISHED_FIXTURE/$2" "$dest/" || exit 1
      shift 2
    done ;;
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
            ...gitEnv,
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
    assert.equal(readFileSync(join(dist, "SHA256SUMS"), "utf8"), expected);
    for (const target of targets)
      assert.deepEqual(
        readFileSync(join(dist, archive(target))),
        readFileSync(join(tested(target), archive(target))),
      );
    const prepared = invoke("prepare", "immutable");
    assert.equal(prepared.status, 0, prepared.stderr);
    assert.equal(readFileSync(output, "utf8"), "");
    for (const scenario of ["wrong-tag", "mutable", "forbidden"]) {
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
    // The real Git push must reject a conflicting tag, rather than retarget it.
    assert.equal(
      git("--git-dir", remote, "rev-parse", "refs/tags/v1.2.3"),
      sha,
    );
    assert.notEqual(invoke("prepare", "new", { GITHUB_SHA: other }).status, 0);
    assert.equal(
      git("--git-dir", remote, "rev-parse", "refs/tags/v1.2.3"),
      sha,
    );
    const retry = invoke("verify", "immutable");
    assert.equal(retry.status, 0, retry.stderr);
    assert.notEqual(invoke("verify", "draft").status, 0);
    assert.notEqual(invoke("verify", "attestation-failed").status, 0);
    assert.notEqual(
      invoke("verify", "immutable", { PUBLISHED_NOW: "true" }).status,
      0,
    );
    for (const target of targets) {
      createAssets("new runner archive bytes");
      assert.equal(
        invoke("verify", "immutable", { PUBLISHED_NOW: "true" }).status,
        0,
      );
      writeFileSync(join(published, archive(target)), "corrupted archive");
      assert.notEqual(invoke("verify", "immutable").status, 0);
      const source = tested(target);
      writeFileSync(join(source, archive(target)), "corrupted archive");
      assert.notEqual(invoke("prepare", "new").status, 0);
      assert.equal(readFileSync(output, "utf8"), "");
      createAssets("new runner archive bytes", true);
      rmSync(join(source, "SHA256SUMS"));
      assert.notEqual(invoke("prepare", "new").status, 0);
      createAssets("new runner archive bytes", true);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
