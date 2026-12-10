import assert from "node:assert/strict";
import test from "node:test";
import { DEV_FIXTURE_LABEL } from "../packages/cli/src/sandbox.ts";
import {
  cacheIds,
  type Guest,
  generatedArtifacts,
  ownedGuests,
} from "../scripts/cleanup.ts";

test("cleanup selects only managed development guests from this checkout", () => {
  const root = "/checkout/current";
  const guest = (id: string, labels: Record<string, string>): Guest => ({
    configuration: { id, labels },
    status: { state: "running" },
  });
  const managed = { "dev.agent-container.managed": "true" };
  const owned = guest("fixture", { ...managed, [DEV_FIXTURE_LABEL]: root });
  const persistent = guest("daily", managed);
  const other = guest("other", {
    ...managed,
    [DEV_FIXTURE_LABEL]: "/checkout/other",
  });
  const unrelated = guest("builder", { [DEV_FIXTURE_LABEL]: root });
  assert.deepEqual(ownedGuests([owned, persistent, other, unrelated], root), [
    owned,
  ]);
});

test("cleanup keeps shared, in-use and unrelated BuildKit records", () => {
  const archive = `os-arm64-${"a".repeat(64)}.tar.gz`;
  const record = (
    id: string,
    description: string,
    inUse = false,
    shared = false,
  ) => ({ id, description, inUse, shared });
  const records = [
    record("owned1", "[base] RUN node /opt/agent-sandbox/install.ts"),
    record("owned2", `[base] ADD .artifacts/${archive} /`),
    record("active1", "[base] COPY x /opt/agent-sandbox/", true),
    record("shared1", "[base] COPY x /opt/agent-sandbox/", false, true),
    record("other1", "[other] RUN npm install"),
    record(
      "other2",
      `[other] ADD .artifacts/os-arm64-${"b".repeat(64)}.tar.gz /`,
    ),
    record("bad|id", "[base] RUN node /opt/agent-sandbox/install.ts"),
  ];
  assert.deepEqual(cacheIds(records, [archive]), ["owned1", "owned2"]);
  assert.deepEqual(cacheIds(records), ["owned1"]);
});

test("cleanup keeps audit evidence and retained worktree handoffs", () => {
  const archive = `os-arm64-${"c".repeat(64)}.tar.gz`;
  assert.deepEqual(
    generatedArtifacts([
      archive,
      "package-cache",
      "release",
      "swift-module-cache",
      "vulnerabilities-repo.json",
      "codex-lifecycle-saved",
      "screenshots",
      "browser-release.json",
      "unrelated",
    ]),
    [archive, "package-cache", "release", "swift-module-cache"],
  );
});
