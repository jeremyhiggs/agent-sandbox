import assert from "node:assert/strict";
import test from "node:test";
import { DEV_FIXTURE_LABEL } from "../packages/cli/src/sandbox.ts";
import {
  appleCacheRecords,
  appleImageInUse,
  cacheIds,
  dockerCacheRecords,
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

test("cache inventories tolerate missing descriptions and empty lists", () => {
  const archive = `os-arm64-${"d".repeat(64)}.tar.gz`;
  assert.deepEqual(appleCacheRecords("null"), []);
  assert.deepEqual(
    cacheIds(
      appleCacheRecords('[{"id":"unknown","inUse":false,"shared":false}]'),
      [archive],
    ),
    [],
  );
  const docker = dockerCacheRecords(
    [
      JSON.stringify({
        ID: "owned",
        Description: "RUN node /opt/agent-sandbox/install.ts",
        Reclaimable: true,
        Shared: false,
      }),
      JSON.stringify({
        ID: "unknown",
        Description: "RUN node /opt/agent-sandbox/install.ts",
        Reclaimable: true,
      }),
      JSON.stringify({ ID: "missing", Reclaimable: true, Shared: false }),
    ].join("\n"),
  );
  assert.deepEqual(cacheIds(docker, [archive]), ["owned"]);
});

test("Apple image cleanup protects aliases and variant digests", () => {
  const image = {
    configuration: {
      name: "docker.io/library/agent-sandbox:base",
      descriptor: { digest: "sha256:index" },
    },
    variants: [{ digest: "sha256:arm" }],
  };
  const guest = (reference?: string, digest?: string): Guest => ({
    configuration: {
      id: "fixture",
      image: { reference, descriptor: { digest } },
    },
    status: { state: "stopped" },
  });
  assert.ok(
    appleImageInUse(
      [guest("library/agent-sandbox:base@sha256:index", "sha256:other")],
      image,
    ),
  );
  assert.ok(
    appleImageInUse([guest("agent-sandbox:other", "sha256:arm")], image),
  );
  assert.ok(
    appleImageInUse([guest("agent-sandbox:other", "sha256:index")], image),
  );
  assert.ok(appleImageInUse([guest("unknown")], image));
  assert.equal(
    appleImageInUse([guest("agent-sandbox:other", "sha256:other")], image),
    false,
  );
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
