import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { runtimePlatform } from "./runtime-platform.ts";

const bootstrap = "scripts/check-bootstrap.ts";
const images = "packages/cli/src/check-images.ts";

function check(
  script: string,
  platform: "darwin" | "linux",
  args: string[] = [],
  rootless = true,
) {
  const bin = mkdtempSync(join(tmpdir(), "check-runtime-"));
  try {
    for (const engine of ["container", "podman", "docker"]) {
      writeFileSync(
        join(bin, engine),
        `#!/bin/sh
printf '%s %s\\n' "${engine}" "$*" >> "$LOG"
if [ "$2" = info ]; then echo "$ROOTLESS"; exit 0; fi
exit 17
`,
        { mode: 0o700 },
      );
    }
    const result = spawnSync(process.execPath, [script, ...args], {
      encoding: "utf8",
      env: {
        PATH: bin,
        NODE_OPTIONS: runtimePlatform(platform, 1000),
        LOG: join(bin, "calls"),
        ROOTLESS: String(rootless),
      },
    });
    assert.notEqual(result.status, 0, "a failed runtime must fail the check");
    return readFileSync(join(bin, "calls"), "utf8").trim().split("\n");
  } finally {
    rmSync(bin, { recursive: true, force: true });
  }
}

for (const script of [bootstrap, images]) {
  const action = script === bootstrap ? "run" : "build";
  test(`${script} uses Apple Container on Mac and stops on failure`, () => {
    const calls = check(script, "darwin");
    assert.equal(calls.length, 1);
    assert.ok(calls[0].startsWith(`container ${action} `));
  });
  test(`${script} uses local rootless Podman on Linux`, () => {
    const calls = check(script, "linux");
    assert.equal(calls.length, 2);
    assert.match(calls[0], /^podman --remote=false info /);
    assert.ok(calls[1].startsWith(`podman --remote=false ${action} `));
  });
  test(`${script} refuses rootful Podman without switching runtimes`, () => {
    const calls = check(script, "linux", [], false);
    assert.equal(calls.length, 1);
    assert.match(calls[0], /^podman --remote=false info /);
  });
  test(`${script} honors an explicit Docker request`, () => {
    const calls = check(script, "linux", ["docker"]);
    assert.equal(calls.length, 1);
    assert.ok(calls[0].startsWith(`docker ${action} `));
  });
}

test("the bootstrap mounts a disposable read-only input directory and removes it on failure", () => {
  const [call] = check(bootstrap, "darwin");
  const mount = call.match(/--volume (.+):\/repo:ro --workdir/);
  assert.ok(mount);
  assert.notEqual(mount[1], process.cwd());
  assert.ok(!existsSync(mount[1]));
  assert.match(
    call,
    /^container run --rm .*@sha256:[a-f0-9]{64} bash scripts\/ci-setup.sh$/,
  );
});
