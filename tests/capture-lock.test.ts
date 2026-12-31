import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { captureLock } from "../scripts/capture-lock.ts";

test("capture excludes live owners, recovers after a crash and releases on cancellation", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "capture-lock-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const lock = join(root, "capture.lock");
  const shared = join(root, "quick-open.lock");
  mkdirSync(shared);
  assert.throws(() => captureLock(shared), { code: "EEXIST" });
  for (const signal of ["SIGKILL", "SIGINT", "SIGTERM"] as const) {
    const child = spawn(process.execPath, [
      "--input-type=module",
      "-e",
      `import { captureLock } from "./scripts/capture-lock.ts";
       const signal = captureLock(process.argv[1]);
       const timer = setTimeout(() => process.exit(1), 10000);
       signal.onabort = () => clearTimeout(timer);
       console.log("ready");`,
      lock,
    ]);
    const exit = once(child, "exit");
    await Promise.race([once(child.stdout, "data"), exit]);
    assert.equal(child.exitCode, null);
    assert.throws(() => captureLock(lock), /Another capture is running/);
    child.kill(signal);
    const crashed = signal === "SIGKILL";
    assert.deepEqual(await exit, crashed ? [null, signal] : [0, null]);
    assert.equal(existsSync(lock), crashed);
  }
});
