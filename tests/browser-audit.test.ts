import assert from "node:assert/strict";
import { test } from "node:test";
import {
  auditBrowser,
  browserReport,
  chromeRelease,
} from "../scripts/browser-audit.ts";

const advisoryURL = "https://example.invalid/desktop-release";

test("a rate-limited page still reports security fixes after Retry-After", async (t) => {
  const requests: string[] = [];
  const waits: number[] = [];
  t.mock.method(globalThis, "fetch", async (url: URL) => {
    requests.push(url.href);
    if (requests.length === 1)
      return new Response(null, {
        status: 429,
        headers: { "Retry-After": "12" },
      });
    return Response.json({
      feed: {
        entry: [
          {
            content: { $t: "100.0.1.8 for Linux. Medium CVE-2099-1001" },
            link: [{ rel: "alternate", href: advisoryURL }],
          },
        ],
        link: [],
      },
    });
  });
  const report = await auditBrowser("100.0.1.7", async (ms) => {
    waits.push(ms);
  });
  assert.deepEqual(waits, [12000]);
  assert.equal(requests.length, 2);
  assert.equal(requests[0], requests[1]);
  assert.deepEqual(
    report.blocking.map((issue) => issue.id),
    ["CVE-2099-1001"],
  );
});

test("persistent rate limits fail after two bounded retries", async (t) => {
  const waits: number[] = [];
  const request = t.mock.method(
    globalThis,
    "fetch",
    async () => new Response(null, { status: 429 }),
  );
  await assert.rejects(
    auditBrowser("100.0.1.7", async (ms) => {
      waits.push(ms);
    }),
    /HTTP 429/,
  );
  assert.deepEqual(waits, [5000, 15000]);
  assert.equal(request.mock.callCount(), 3);
});

test("the audit fails rather than retrying before a long server deadline", async (t) => {
  t.mock.method(
    globalThis,
    "fetch",
    async () =>
      new Response(null, {
        status: 429,
        headers: { "Retry-After": new Date(Date.now() + 120000).toUTCString() },
      }),
  );
  await assert.rejects(
    auditBrowser("100.0.1.7", async () => assert.fail("unexpected retry")),
    /HTTP 429/,
  );
});

test("other feed errors fail immediately", async (t) => {
  t.mock.method(
    globalThis,
    "fetch",
    async () => new Response(null, { status: 403 }),
  );
  await assert.rejects(
    auditBrowser("100.0.1.7", async () => assert.fail("unexpected retry")),
    /HTTP 403/,
  );
});

test("a newer Linux release with only Low or ungraded changes passes", () => {
  const low = chromeRelease(
    "Updated to 100.0.1.8 for Linux. <b>Low</b>&nbsp;CVE-2099-1001",
    advisoryURL,
  );
  const later = chromeRelease(
    "Updated to 100.0.1.9 for Linux. A stability improvement.",
    advisoryURL,
  );
  assert.ok(low && later);
  const result = browserReport("100.0.1.7", [later, low]);
  assert.deepEqual(
    result.advisories.map(({ id }) => id),
    ["CVE-2099-1001"],
  );
  assert.deepEqual(result.blocking, []);
});

test("the gate reports published Medium, High, and Critical fixes newer than the pin", () => {
  const release = chromeRelease(
    `Updated to 100.0.1.101 for Mac and Windows and 100.0.1.100 to Linux.
    Medium CVE-2099-1002 <strong>High</strong> CVE-2099-1003
    Critical CVE-2099-1004`,
    advisoryURL,
  );
  assert.ok(release);
  const result = browserReport("100.0.1.99", [release]);
  assert.deepEqual(
    result.blocking.map(({ id, fixedIn }) => [id, fixedIn]),
    [
      ["CVE-2099-1002", "100.0.1.100"],
      ["CVE-2099-1003", "100.0.1.100"],
      ["CVE-2099-1004", "100.0.1.100"],
    ],
  );
});

test("a fix already in the pin is excluded even if a later post repeats the CVE", () => {
  const pinned = chromeRelease(
    "Chrome 100.0.1.8 (Linux) 100.0.1.8/.9 (Windows/Mac). High CVE-2099-1005",
    advisoryURL,
  );
  const newer = chromeRelease(
    "Chrome 100.0.1.10 for Windows, Mac, and Linux. High CVE-2099-1005",
    advisoryURL,
  );
  assert.ok(pinned && newer);
  assert.deepEqual(browserReport("100.0.1.8", [newer, pinned]).blocking, []);
});

test("severity-rated Chromium issues are reported before a CVE is assigned", () => {
  const original = chromeRelease(
    `Updated to 100.0.1.8 for Linux. Security Fixes and Rewards
    [N/A][<a href="https://issues.chromium.org/issues/466192044">466192044</a>] <b>High:</b> A security fix.
    [$1000][466192045] Low: A second fix.`,
    advisoryURL,
  );
  const updated = chromeRelease(
    "Updated to 100.0.1.9 for Linux. [N/A][466192044] High CVE-2099-1007",
    advisoryURL,
  );
  assert.ok(original && updated);
  assert.deepEqual(
    browserReport("100.0.1.7", [updated, original]).blocking.map(
      ({ id }) => id,
    ),
    ["Chromium issue 466192044"],
  );
  assert.deepEqual(
    browserReport("100.0.1.8", [updated, original]).blocking,
    [],
  );
});

test("Desktop updates for Windows and Mac alone do not apply to the Linux guest", () => {
  assert.equal(
    chromeRelease(
      "Updated to 100.0.1.9 for Windows and Mac. Critical CVE-2099-1006",
      advisoryURL,
    ),
    undefined,
  );
});
