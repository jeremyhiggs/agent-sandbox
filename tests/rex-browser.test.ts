import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { findBrowser } from "../skills/rex-block-capture/scripts/record-rex-viewport.mjs";

const original = process.env;
let root: string, early: string, late: string;
afterEach(() => {
  process.env = original;
  rmSync(root, { recursive: true, force: true });
});
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "rex-browser-")));
  early = join(root, "early");
  late = join(root, "late");
  mkdirSync(early);
  mkdirSync(late);
  process.env = { PATH: [early, late].join(delimiter) };
});

test("a missing browser stops capture before host or Rex setup", () => {
  const result = spawnSync(
    process.execPath,
    ["packages/rex/control-smoke.ts", "--capture"],
    { encoding: "utf8" },
  );
  assert.equal(result.status, 1);
  assert.match(result.stderr, /No Chromium or Chrome executable found on PATH/);
});

test("Chrome works when Chromium candidates are unusable", () => {
  mkdirSync(join(early, "chromium"));
  writeFileSync(join(early, "chromium-browser"), "", { mode: 0o600 });
  const chrome = join(late, "google-chrome");
  writeFileSync(chrome, "", { mode: 0o700 });
  assert.equal(findBrowser(), chrome);
});

test("Chromium wins even later on PATH", () => {
  writeFileSync(join(early, "google-chrome"), "", { mode: 0o700 });
  writeFileSync(join(late, "chromium-browser"), "", { mode: 0o700 });
  assert.equal(findBrowser(), join(late, "chromium-browser"));
});

test("the legacy Chrome override takes a command name", () => {
  writeFileSync(join(early, "chromium"), "", { mode: 0o700 });
  writeFileSync(join(late, "custom"), "", { mode: 0o700 });
  process.env.REX_CAPTURE_CHROME = "custom";
  assert.equal(findBrowser(), join(late, "custom"));
});

test("the Chromium override wins and follows Mac bundle links", () => {
  const bundle = join(late, "Chromium.app", "Contents", "MacOS", "Chromium");
  mkdirSync(dirname(bundle), { recursive: true });
  writeFileSync(bundle, "", { mode: 0o700 });
  const alias = join(early, "browser link");
  symlinkSync(bundle, alias);
  process.env.REX_CAPTURE_CHROME = "missing";
  process.env.REX_CAPTURE_CHROMIUM = alias;
  assert.equal(findBrowser(), process.platform === "darwin" ? bundle : alias);
});

test("an invalid override never falls back to another browser", () => {
  writeFileSync(join(early, "chrome"), "", { mode: 0o700 });
  process.env.REX_CAPTURE_CHROMIUM = "missing";
  process.env.REX_CAPTURE_CHROME = "chrome";
  assert.throws(findBrowser, /Cannot run the configured browser: missing/);
});
