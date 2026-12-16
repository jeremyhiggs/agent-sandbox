import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import {
  CODEX_SQLITE_HOME,
  createSandbox,
  mountPlan,
  parseInvocation,
  ROOT,
  repositoryMounts,
  withSymlinkTargets,
} from "../packages/cli/src/sandbox.ts";
import { runtimePlatform } from "./runtime-platform.ts";

function fixture(fn: (root: string) => void) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "sandbox-test-")));
  try {
    fn(root);
  } finally {
    rmSync(root, { recursive: true });
  }
}

function fakeRuntime(root: string) {
  const bin = join(root, "bin"),
    log = join(root, "container.jsonl"),
    state = join(root, "container-labels.json");
  mkdirSync(bin);
  writeFileSync(
    join(bin, "container"),
    `#!/usr/bin/env node
const fs = require('node:fs'), args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(args) + '\\n');
const state = ${JSON.stringify(state)};
if (args[0] === 'run') {
  const labels = Object.fromEntries(args.flatMap((arg, index) => arg === '--label' ? [args[index + 1].split(/=(.*)/s).slice(0, 2)] : []));
  fs.writeFileSync(state, JSON.stringify(labels));
}
if (args[0] === 'inspect') {
  const labels = fs.existsSync(state) ? JSON.parse(fs.readFileSync(state)) : {'dev.agent-container.managed':'true','dev.agent-container.herdr':'false','dev.agent-container.checkout':'/workspace'};
  console.log(JSON.stringify([{configuration:{labels}}]));
}
if (args[0] === 'exec' && args[2] === 'hc' && args[3] === 'run') console.log(JSON.stringify({address:'t1'}));
`,
    { mode: 0o755 },
  );
  return {
    bin,
    env: {
      ...process.env,
      NODE_OPTIONS: runtimePlatform("darwin"),
      PATH: `${bin}:${dirname(process.execPath)}`,
    },
    calls: (): string[][] =>
      readFileSync(log, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line)),
  };
}

test("Rex and Herdr creation options are mutually exclusive", () => {
  const launch = ["run", "--name", "worker", "--rex"];
  assert.equal(parseInvocation(launch).options.rex, true);
  for (const flags of [
    ["--herdr"],
    ["--hc-session", "review"],
    ["--herdr-space", "worker/space", "--herdr-tab", "worker/tab"],
  ])
    assert.throws(
      () => parseInvocation([...launch, ...flags]),
      /--rex.*mutually exclusive/,
    );
  assert.throws(
    () => parseInvocation(["shell", "--name", "worker", "--rex"]),
    /--rex.*creation/,
  );
});

test("Rex launches literal guest workloads and reuses the recorded session", () => {
  fixture((root) => {
    const { bin, calls, env } = fakeRuntime(root);
    const log = join(root, "rex.jsonl");
    const server = "unix:///tmp/rex-test.sock";
    const session = "session:9d1af292-eb34-4448-bbe3-128c86a3c0a2";
    const block = "block:6e7a6fdc-f843-4707-93ac-e7e24fe85891";
    writeFileSync(
      join(bin, "rex"),
      `#!/usr/bin/env node
const fs = require('node:fs'), args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(args) + '\\n');
if (args.includes('whoami')) console.log(JSON.stringify({endpoint: ${JSON.stringify(server)}, principal: {kind: 'peer', uid: process.getuid()}}));
if (args.includes('session.create')) console.log(JSON.stringify({session_id: ${JSON.stringify(session)}}));
if (args.includes('run')) console.log(JSON.stringify({block_ids: [${JSON.stringify(block)}]}));
if (args.includes('ls') && args.includes('block')) console.log(JSON.stringify({blocks: [{block_id: ${JSON.stringify(block)}}]}));
if (args.includes('ls') && !args.includes('block')) console.log(JSON.stringify({sessions: [{session_id: ${JSON.stringify(session)}}]}));
`,
      { mode: 0o755 },
    );
    const invoke = (command: string, ...args: string[]) =>
      JSON.parse(
        execFileSync(
          process.execPath,
          [
            join(ROOT, "packages/cli/src/sandbox.ts"),
            command,
            "--name",
            "worker",
            "--json",
            ...args,
          ],
          { cwd: root, env, encoding: "utf8" },
        ),
      ).data;
    const launched = invoke(
      "run",
      "--rex",
      "--no-nested-containers",
      "--exec",
      "printf",
      "%s",
      "literal; $(x)",
    );
    assert.deepEqual(launched, {
      name: "worker",
      detached: true,
      terminal: block,
      address: block,
      rex_server: server,
      rex_session: session,
    });
    assert.equal(
      invoke("shell", "--detach", "--agent", "codex", "--prompt", "Say hi")
        .terminal,
      block,
    );
    assert.deepEqual(invoke("terminals").blocks, [{ block_id: block }]);
    invoke("stop");
    assert.equal(invoke("start", "--detach").rex_session, session);
    invoke("delete");
    const rexCalls: string[][] = readFileSync(log, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    assert.equal(
      rexCalls.filter((args) => args.includes("session.create")).length,
      1,
    );
    const workloads = rexCalls.filter((args) => args.includes("run"));
    assert.equal(workloads.length, 3);
    for (const args of workloads)
      assert.equal(args[args.indexOf("-s") + 1], session);
    assert.deepEqual(workloads[0].slice(workloads[0].indexOf("--") + 1), [
      join(bin, "container"),
      "exec",
      "-it",
      "--workdir",
      "/workspace",
      "worker",
      "printf",
      "%s",
      "literal; $(x)",
    ]);
    assert.deepEqual(workloads[1].slice(-2), ["--", "Say hi"]);
    assert.deepEqual(rexCalls.at(-1)?.slice(-2), ["kill", session]);
    const containerCalls = calls();
    assert.ok(containerCalls.some((args) => args[0] === "start"));
    assert.ok(containerCalls.some((args) => args[0] === "stop"));
    assert.ok(containerCalls.some((args) => args[0] === "delete"));
    assert.ok(
      containerCalls.every(
        (args) =>
          !args.includes("hc") &&
          !args.some((arg) => arg.startsWith("HC_SOCKET=")),
      ),
    );
  });
});

test("nested port mappings accept only two numeric TCP ports at creation", () => {
  const args = ["run", "--name", "nested"];
  assert.deepEqual(
    parseInvocation([...args, "--publish", "8080:80", "--publish", "8081:81"])
      .options.publish,
    ["8080:80", "8081:81"],
  );
  for (const port of ["0:80", "8080:65536", "0.0.0.0:8080:80", "8080:80/udp"])
    assert.throws(
      () => parseInvocation([...args, "--publish", port]),
      /expects HOST_PORT:GUEST_PORT/,
    );
  assert.throws(
    () =>
      parseInvocation(["start", "--name", "nested", "--no-nested-containers"]),
    /chosen with run/,
  );
});

test("Git identity overrides are literal creation settings", () => {
  const parsed = parseInvocation([
    "run",
    "--name",
    "identity",
    "--git-name",
    "Example User",
    "--git-email",
    "user@example.invalid",
  ]);
  assert.equal(parsed.options["git-name"], "Example User");
  assert.equal(parsed.options["git-email"], "user@example.invalid");
  for (const command of ["shell", "start", "build", "scan", "stop", "delete"])
    assert.throws(
      () =>
        parseInvocation([
          command,
          "--name",
          "identity",
          "--git-name",
          "Example User",
        ]),
      /Git identity.*creation/,
    );
  for (const flag of ["--git-name", "--git-email"])
    for (const value of [
      "",
      " \t",
      "first\nsecond",
      "first\rsecond",
      "first\0second",
    ])
      assert.throws(
        () => parseInvocation(["run", "--name", "identity", flag, value]),
        /Git identity/,
      );
});

test("directory mounts preserve multiple explicit destinations and access modes", () =>
  fixture((root) => {
    const home = join(root, "home"),
      a = join(root, "repo a"),
      b = join(root, "data");
    for (const path of [home, a, b]) mkdirSync(path);
    const options = parseInvocation([
      "run",
      "--name",
      "test",
      "--mount-codex-auth",
      "--mount-skills",
      "-v",
      `${a}:/workspace/repo:rw`,
      "--volume",
      `${b}:/data:ro`,
    ]).options;
    assert.equal(options["mount-codex-auth"], true);
    assert.equal(options["mount-skills"], true);
    assert.throws(
      () =>
        parseInvocation(["run", "--name", "test", "--mount", `${a}:/data:ro`]),
      /Unknown option/,
    );
    const plan = mountPlan(undefined, home, { volume: options.volume });
    assert.deepEqual(
      [...plan.entries()],
      [
        ["/data", { source: b, readonly: true }],
        ["/workspace/repo", { source: a, readonly: false }],
      ],
    );
    for (const spec of [
      a,
      `${a}:/data`,
      `${a}:relative:rw`,
      `${a}:/data:bad`,
    ]) {
      assert.throws(
        () => parseInvocation(["run", "--name", "test", "--volume", spec]),
        /volume/i,
      );
    }
    assert.throws(
      () =>
        mountPlan(undefined, home, {
          volume: [`${a}:/data:ro`, `${b}:/data/child:rw`],
        }),
      /overlap|conflict/i,
    );
    assert.throws(
      () => mountPlan(undefined, home, { volume: [`${home}:/data:ro`] }),
      /host home/i,
    );
    assert.throws(
      () => mountPlan(undefined, home, { volume: [`${homedir()}:/data:ro`] }),
      /host home/i,
    );
    writeFileSync(join(root, "file"), "file");
    assert.throws(
      () => mountPlan(undefined, home, { volume: [`${root}/file:/data:ro`] }),
      /directory/i,
    );
    assert.throws(
      () => mountPlan(undefined, home, { volume: [`${a}:/proc:rw`] }),
      /reserved|runtime/i,
    );
  }));

test("Codex auth sharing mounts only the read-only credential file", () =>
  fixture((root) => {
    const codex = join(root, ".codex");
    const runtime = fakeRuntime(root);
    mkdirSync(codex);
    writeFileSync(join(codex, "auth.json"), "{}\n");
    writeFileSync(join(codex, "auth.json.lock"), "");
    writeFileSync(join(codex, "config.toml"), "# host only\n");
    writeFileSync(join(codex, "history.jsonl"), "private history\n");
    mkdirSync(join(codex, "sessions"));
    const workspace = join(root, "fixture");
    mkdirSync(workspace);
    execFileSync(
      process.execPath,
      [
        join(ROOT, "packages/cli/src/sandbox.ts"),
        "run",
        "--name",
        "auth-file",
        "--home",
        root,
        "--mount-codex-auth",
        "--volume",
        `${workspace}:/workspace:ro`,
        "--exec",
        "true",
      ],
      { env: runtime.env },
    );
    const calls = runtime.calls();
    const launch = calls.find((args) => args[0] === "run")!;
    const auth = join(codex, "auth.json");
    const volumes = launch.flatMap((arg, index) =>
      arg === "--volume" ? [launch[index + 1]] : [],
    );
    assert.deepEqual(volumes, [
      `${auth}:${auth}:ro`,
      `${workspace}:/workspace:ro`,
    ]);
    assert.ok(launch.includes(`CODEX_HOME=${codex}`));
    assert.ok(launch.includes("--masked-path"));
    const prep = calls.find(
      (args) => args[0] === "exec" && args[1] === "--user",
    );
    assert.ok(prep);
    assert.ok(prep.includes(codex));
    assert.ok(!prep.includes("/workspace"));
    assert.ok(!calls.some((args) => args.includes("ln")));
  }));

test("directory targets normalize trailing slashes before home and overlap checks", () =>
  fixture((root) => {
    const home = join(root, "home"),
      data = join(root, "data");
    mkdirSync(home);
    mkdirSync(data);
    for (const target of [home, home + "/"]) {
      assert.throws(
        () => mountPlan(undefined, home, { volume: [`${data}:${target}:rw`] }),
        /reserved/,
      );
    }
    assert.deepEqual(
      [
        ...mountPlan(undefined, home, {
          volume: [`${data}:/reference/:ro`],
        }).keys(),
      ],
      ["/reference"],
    );
    assert.throws(
      () =>
        mountPlan(undefined, home, {
          volume: [`${data}:/reference/:ro`, `${data}:/reference:rw`],
        }),
      /overlap/,
    );
  }));

test("directory aliases cannot widen Codex auth or write through shared skills", () =>
  fixture((root) => {
    const home = join(root, "home"),
      codex = join(home, ".codex"),
      skills = join(home, ".agents", "skills"),
      data = join(root, "data");
    for (const path of [codex, skills, data])
      mkdirSync(path, { recursive: true });
    writeFileSync(join(codex, "auth.json"), "{}");
    const auth = { "mount-codex-auth": true };
    assert.throws(
      () =>
        mountPlan(undefined, home, { ...auth, volume: [`${codex}:/alias:ro`] }),
      /Codex state/,
    );
    const link = join(root, "auth-alias");
    symlinkSync(codex, link);
    assert.throws(
      () =>
        mountPlan(undefined, home, { ...auth, volume: [`${link}:/alias:rw`] }),
      /Codex state/,
    );
    assert.throws(
      () =>
        mountPlan(undefined, home, {
          ...auth,
          volume: [`${data}:${codex}:rw`],
        }),
      /reserved/,
    );
    assert.throws(
      () =>
        mountPlan(undefined, home, {
          "mount-skills": true,
          volume: [`${join(home, ".agents")}:/alias:rw`],
        }),
      /read-only shared skills/,
    );
    const normal = mountPlan(undefined, home, {
      ...auth,
      "mount-skills": true,
      volume: [`${data}:/data:rw`],
    });
    assert.equal(normal.get(join(codex, "auth.json"))?.readonly, true);
    assert.equal(normal.get("/data")?.readonly, false);
  }));

test("case aliases cannot expose protected host directories", (t) =>
  fixture((root) => {
    const home = join(root, "home"),
      codex = join(home, ".codex"),
      skills = join(home, ".agents", "skills");
    for (const path of [codex, skills]) mkdirSync(path, { recursive: true });
    writeFileSync(join(codex, "auth.json"), "{}");
    mkdirSync(join(codex, "sessions"));
    mkdirSync(join(skills, "review"));
    if (!existsSync(join(root, "HOME"))) {
      t.skip("Requires a case-insensitive filesystem");
      return;
    }
    assert.throws(
      () => mountPlan(undefined, home, { volume: [`${root}/HOME:/alias:ro`] }),
      /host home/,
    );
    for (const path of [".CODEX", ".CODEX/sessions"]) {
      assert.throws(
        () =>
          mountPlan(undefined, home, {
            "mount-codex-auth": true,
            volume: [`${home}/${path}:/alias:rw`],
          }),
        /Codex state/,
      );
    }
    for (const path of [".AGENTS", ".AGENTS/skills", ".AGENTS/skills/review"]) {
      assert.throws(
        () =>
          mountPlan(undefined, home, {
            "mount-skills": true,
            volume: [`${home}/${path}:/alias:rw`],
          }),
        /read-only shared skills/,
      );
    }
    const targets = mountPlan(undefined, home, {
      volume: [`${skills}:/Input:ro`, `${skills}:/input:ro`],
    });
    assert.equal(targets.size, 2);
    mkdirSync(join(skills, "shared"));
    symlinkSync(
      join(root, "HOME", ".agents", "skills", "shared"),
      join(skills, "review", "nested"),
    );
    assert.throws(
      () => mountPlan(undefined, home, { "mount-skills": true }),
      /Nested skill symlink/,
    );
  }));

test("linked worktree mounts checkout and common Git directory without main checkout", () =>
  fixture((root) => {
    const main = join(root, "main"),
      work = join(root, "linked worktree");
    execFileSync("git", ["init", "-q", main]);
    execFileSync("git", [
      "-C",
      main,
      "worktree",
      "add",
      "--orphan",
      "-qb",
      "test",
      work,
    ]);
    assert.deepEqual(
      new Set(repositoryMounts(work)),
      new Set([work, join(main, ".git")]),
    );
    const common = process.env.GIT_COMMON_DIR;
    process.env.GIT_COMMON_DIR = join(root, "not-a-git-store");
    try {
      assert.deepEqual(
        new Set(repositoryMounts(work)),
        new Set([work, join(main, ".git")]),
      );
    } finally {
      if (common === undefined) delete process.env.GIT_COMMON_DIR;
      else process.env.GIT_COMMON_DIR = common;
    }
    assert.deepEqual([...mountPlan(undefined, root).keys()], []);
    assert.deepEqual(
      new Set(mountPlan(work, root).keys()),
      new Set([work, join(main, ".git")]),
    );
    const git = readFileSync(join(work, ".git"), "utf8").trim().slice(8);
    const head = readFileSync(join(git, "HEAD"), "utf8");
    writeFileSync(join(git, "HEAD"), "invalid HEAD");
    assert.throws(() => mountPlan(work, root), /Invalid Git metadata/);
    writeFileSync(join(git, "HEAD"), head);
    const unrelated = join(root, "unrelated");
    execFileSync("git", ["init", "-q", unrelated]);
    writeFileSync(join(git, "commondir"), join(unrelated, ".git"));
    assert.throws(() => mountPlan(work, root), /registered.*common Git store/);
  }));

test("invalid Git selections fail before looking for the container runtime", () =>
  fixture((root) => {
    const empty = join(root, "empty"),
      malformed = join(root, "malformed"),
      badHead = join(root, "bad-head"),
      special = join(root, "special"),
      outside = join(root, "outside"),
      linked = join(root, "linked");
    mkdirSync(join(empty, ".git"), { recursive: true });
    mkdirSync(malformed);
    writeFileSync(join(malformed, ".git"), "not a gitfile");
    mkdirSync(outside);
    mkdirSync(linked);
    symlinkSync(join(empty, ".git"), join(linked, ".git"));
    execFileSync("git", ["init", "-q", badHead]);
    writeFileSync(join(badHead, ".git", "HEAD"), "invalid HEAD");
    mkdirSync(special);
    execFileSync("mkfifo", [join(special, ".git")]);
    const bin = join(root, "bin");
    mkdirSync(bin);
    symlinkSync(
      execFileSync("which", ["git"], { encoding: "utf8" }).trim(),
      join(bin, "git"),
    );
    const path = process.env.PATH;
    process.env.PATH = bin;
    try {
      for (const git of [
        empty,
        malformed,
        badHead,
        special,
        outside,
        linked,
        join(malformed, ".git"),
      ])
        assert.throws(
          () =>
            createSandbox({
              "mount-git": git,
              home: root,
              name: "invalid",
              herdr: false,
            }),
          /Invalid Git metadata|Unrecognized Git pointer|No Git checkout|Git metadata cannot be a symlink|--mount-git requires a directory/,
        );
    } finally {
      process.env.PATH = path;
    }
  }));

test("Git sharing does not resolve .jj links into additional host mounts", () =>
  fixture((root) => {
    const work = join(root, "work"),
      unrelated = join(root, "private");
    mkdirSync(join(work, ".jj"), { recursive: true });
    mkdirSync(unrelated);
    symlinkSync(unrelated, join(work, ".jj", "repo"));
    assert.deepEqual([...mountPlan(work, root).keys()], [work]);
  }));

test("read-only skill aliases into Codex keep a read-only overlay", () =>
  fixture((root) => {
    const work = join(root, "work"),
      target = join(root, ".codex", "shared-skill"),
      skills = join(root, ".agents", "skills");
    mkdirSync(work);
    mkdirSync(target, { recursive: true });
    writeFileSync(join(root, ".codex", "auth.json"), "{}\n");
    mkdirSync(skills, { recursive: true });
    symlinkSync(target, join(skills, "example"));
    assert.equal(
      mountPlan(work, root, {
        "mount-codex-auth": true,
        "mount-skills": true,
      }).get(target)?.readonly,
      true,
    );
    unlinkSync(join(skills, "example"));
    symlinkSync(join(root, ".codex"), join(skills, "example"));
    assert.throws(
      () =>
        mountPlan(work, root, {
          "mount-codex-auth": true,
          "mount-skills": true,
        }),
      /Codex directory cannot also be a shared skill root/,
    );
  }));

test("Codex auth must be an existing regular file", () =>
  fixture((root) => {
    const work = join(root, "work"),
      codex = join(root, ".codex"),
      other = join(root, "dotfiles");
    mkdirSync(work);
    mkdirSync(codex);
    mkdirSync(other);
    assert.throws(
      () => mountPlan(work, root, { "mount-codex-auth": true }),
      /existing regular file/,
    );
    for (const name of ["auth.json"]) {
      const target = join(other, name);
      writeFileSync(target, "fixture");
      symlinkSync(target, join(codex, name));
      assert.throws(
        () => mountPlan(work, root, { "mount-codex-auth": true }),
        /must be an existing regular file/,
      );
      unlinkSync(join(codex, name));
    }
  }));

test("Git sharing cannot also expose host Codex state", () =>
  fixture((root) => {
    mkdirSync(join(root, ".codex"));
    assert.throws(
      () => mountPlan(root, root, { "mount-codex-auth": true }),
      /Git sharing cannot also expose/,
    );
    mkdirSync(join(root, ".codex", "repo"));
    assert.throws(
      () =>
        mountPlan(join(root, ".codex", "repo"), root, {
          "mount-codex-auth": true,
        }),
      /Git sharing cannot also expose/,
    );
    const main = join(root, ".codex", "repo"),
      work = join(root, "work");
    execFileSync("git", ["init", "-q", main]);
    execFileSync("git", [
      "-C",
      main,
      "worktree",
      "add",
      "--orphan",
      "-qb",
      "auth-file",
      work,
    ]);
    assert.throws(
      () => mountPlan(work, root, { "mount-codex-auth": true }),
      /Git sharing cannot also expose/,
    );
  }));

test("a symlinked Codex home is rejected before mounting credentials", () =>
  fixture((root) => {
    const work = join(root, "work"),
      target = join(root, "state", "codex");
    mkdirSync(work);
    mkdirSync(target, { recursive: true });
    symlinkSync(target, join(root, ".codex"));
    assert.throws(
      () => mountPlan(work, root, { "mount-codex-auth": true }),
      /Codex directory.*symlink/,
    );
  }));

test("chained skill symlinks fail clearly before VM creation", () =>
  fixture((root) => {
    const skills = join(root, "skills"),
      target = join(root, "actual");
    mkdirSync(skills);
    mkdirSync(target);
    symlinkSync(target, join(root, "intermediate"));
    symlinkSync(join(root, "intermediate"), join(skills, "example"));
    assert.throws(() => withSymlinkTargets([skills]), /chained symlink/);
  }));

test("skill symlink targets are explicit mounts", () =>
  fixture((root) => {
    const skills = join(root, "skills"),
      target = join(root, "elsewhere", "skill");
    mkdirSync(skills);
    mkdirSync(target, { recursive: true });
    symlinkSync(target, join(skills, "example"));
    assert.deepEqual(
      new Set(withSymlinkTargets([skills])),
      new Set([skills, target]),
    );
  }));

test("nested links in a checkout-backed skill cannot add host mounts", () =>
  fixture((root) => {
    const work = join(root, "work"),
      skills = join(root, ".agents", "skills"),
      target = join(work, "skills", "review"),
      secret = join(root, ".ssh");
    mkdirSync(skills, { recursive: true });
    mkdirSync(target, { recursive: true });
    mkdirSync(secret);
    symlinkSync(target, join(skills, "review"));
    symlinkSync(secret, join(target, "secrets"));
    assert.throws(
      () => mountPlan(work, root, { "mount-skills": true }),
      /outside approved skill roots/,
    );
  }));

test("nested skill links inside approved roots need no additional mounts", () =>
  fixture((root) => {
    const skills = join(root, "skills"),
      target = join(root, "elsewhere", "review"),
      assets = join(target, "assets");
    mkdirSync(skills);
    mkdirSync(assets, { recursive: true });
    symlinkSync(target, join(skills, "review"));
    symlinkSync(assets, join(target, "asset-link"));
    symlinkSync(target, join(target, "self"));
    assert.deepEqual(
      new Set(withSymlinkTargets([skills])),
      new Set([skills, target]),
    );
  }));

test("a linked skills directory does not approve links inside its target", () =>
  fixture((root) => {
    const skills = join(root, "skills"),
      target = join(root, "work", "skills"),
      secret = join(root, ".ssh");
    mkdirSync(target, { recursive: true });
    mkdirSync(secret);
    symlinkSync(target, skills);
    assert.deepEqual(
      new Set(withSymlinkTargets([skills], root)),
      new Set([skills, target]),
    );
    symlinkSync(secret, join(target, "secrets"));
    assert.throws(
      () => withSymlinkTargets([skills], root),
      /outside approved skill roots/,
    );
  }));

test("skill roots reject symlinked ancestors before approving their contents", () =>
  fixture((root) => {
    const work = join(root, "work"),
      secret = join(root, ".ssh");
    mkdirSync(join(work, "skills"), { recursive: true });
    mkdirSync(secret);
    symlinkSync(work, join(root, ".agents"));
    symlinkSync(secret, join(work, "skills", "secrets"));
    assert.throws(
      () => mountPlan(work, root, { "mount-skills": true }),
      /symlinked ancestors/,
    );
  }));

test("skill symlink cannot expose host home", () =>
  fixture((root) => {
    const skills = join(root, ".agents", "skills");
    mkdirSync(skills, { recursive: true });
    mkdirSync(join(root, ".codex"));
    writeFileSync(join(root, ".codex", "auth.json"), "{}\n");
    mkdirSync(join(root, "project"));
    symlinkSync(root, join(skills, "unsafe"));
    assert.throws(
      () =>
        mountPlan(join(root, "project"), root, {
          "mount-codex-auth": true,
          "mount-skills": true,
        }),
      /host home/,
    );
  }));

test("unrelated dangling Codex cache symlinks do not block the mount plan", () =>
  fixture((root) => {
    const work = join(root, "project");
    mkdirSync(work);
    mkdirSync(join(root, ".codex", ".tmp"), { recursive: true });
    writeFileSync(join(root, ".codex", "auth.json"), "{}\n");
    symlinkSync(
      join(root, "missing-cache-file"),
      join(root, ".codex", ".tmp", "old"),
    );
    assert.deepEqual(
      new Set(mountPlan(work, root, { "mount-codex-auth": true }).keys()),
      new Set([work, join(root, ".codex", "auth.json")]),
    );
  }));

test("dangling skill symlinks stay dangling without preventing other skill mounts", () =>
  fixture((root) => {
    const skills = join(root, "skills");
    mkdirSync(skills);
    symlinkSync(join(root, "deleted-skill"), join(skills, "old"));
    assert.deepEqual(withSymlinkTargets([skills]), [skills]);
  }));

test("Herdr names fail before filesystem or container access when too long", () =>
  fixture((root) => {
    const name = "a".repeat(33);
    assert.throws(
      () => createSandbox({ name, herdr: true, home: join(root, "missing") }),
      /at most 32 characters/,
    );
    assert.doesNotThrow(() => parseInvocation(["run", "--name", name]));
  }));

test("bare invocation prints help without creating a sandbox", () => {
  const output = execFileSync(
    process.execPath,
    [join(ROOT, "packages/cli/src/sandbox.ts")],
    {
      env: { ...process.env, PATH: "" },
      encoding: "utf8",
    },
  );
  assert.match(output, /Usage: agent-sandbox COMMAND/);
});

test("--skill reads the bundled guidance outside a checkout without host tools", () =>
  fixture((root) => {
    const output = execFileSync(
      process.execPath,
      [join(ROOT, "packages/cli/src/sandbox.ts"), "--skill"],
      {
        cwd: root,
        env: { ...process.env, PATH: "" },
        encoding: "utf8",
      },
    );
    assert.equal(
      output,
      readFileSync(join(ROOT, "skills", "agent-sandbox", "SKILL.md"), "utf8"),
    );
  }));

test("--mount-git opts into sharing the current or specified checkout", () => {
  const args = ["run", "--name", "feature"];
  assert.equal(parseInvocation(args).options["mount-git"], undefined);
  assert.deepEqual(parseInvocation(args).options.volume, []);
  assert.equal(
    parseInvocation([...args, "--mount-git"]).options["mount-git"],
    ".",
  );
  assert.equal(
    parseInvocation([...args, "--mount-git", "/a worktree"]).options[
      "mount-git"
    ],
    "/a worktree",
  );
  assert.equal(
    parseInvocation([...args, "--mount-git=../work"]).options["mount-git"],
    "../work",
  );
  assert.equal(
    parseInvocation([...args, "--mount-git", "--mount-skills"]).options[
      "mount-git"
    ],
    ".",
  );
  const custom = parseInvocation([
    ...args,
    "--mount-git",
    "--exec",
    "echo",
    "--mount-git",
    "literal",
  ]);
  assert.equal(custom.options["mount-git"], ".");
  assert.deepEqual(custom.argv, ["echo", "--mount-git", "literal"]);
  assert.throws(
    () => parseInvocation([...args, "--checkout", "."]),
    /Unknown option/,
  );
  assert.throws(
    () => parseInvocation([...args, "--volume", "git"]),
    /--volume requires/,
  );
  assert.throws(
    () => parseInvocation([...args, "--mount-git="]),
    /nonempty path/,
  );
  assert.throws(
    () => parseInvocation(["shell", "--name", "feature", "--mount-git"]),
    /chosen at creation/,
  );
});

test("prompts require an explicit agent and remain literal", () => {
  assert.throws(
    () => parseInvocation(["run", "--name", "test", "--prompt", "Fix tests"]),
    /requires --agent/,
  );
  for (const agent of ["codex", "opencode", "claude", "agy"]) {
    const prompt = "--literal; $(not-a-shell-command)";
    const parsed = parseInvocation([
      "run",
      "--name",
      "test",
      "--agent",
      agent,
      "--prompt",
      prompt,
    ]);
    assert.equal(parsed.options.agent, agent);
    if (agent === "codex") {
      assert.ok(parsed.argv.includes(`sqlite_home="${CODEX_SQLITE_HOME}"`));
      assert.ok(parsed.argv.includes("check_for_update_on_startup=false"));
    }
    if (agent === "agy")
      assert.deepEqual(parsed.argv, [
        "agy",
        "--dangerously-skip-permissions",
        `--prompt-interactive=${prompt}`,
      ]);
    else
      assert.ok(
        parsed.argv.includes(prompt) ||
          parsed.argv.includes("--prompt=" + prompt),
      );
  }
});

test("Antigravity login copying requires a new Antigravity sandbox", () => {
  for (const args of [
    ["run", "--agent", "codex"],
    ["shell", "--agent", "agy"],
    ["start", "--agent", "agy"],
  ])
    assert.throws(
      () => parseInvocation([...args, "--name", "sample", "--copy-agy-auth"]),
      /requires run --agent agy/,
    );
});

test("the common login option selects the existing agent-specific mechanisms", () => {
  const args = ["run", "--name", "sample", "--use-host-login"];
  const codex = parseInvocation([...args, "--agent", "codex"]).options;
  assert.equal(codex["mount-codex-auth"], true);
  assert.equal(codex["copy-agy-auth"], false);
  const agy = parseInvocation([...args, "--agent", "agy"]).options;
  assert.equal(agy["copy-agy-auth"], true);
  assert.equal(agy["mount-codex-auth"], false);
  for (const agent of ["claude", "opencode"]) {
    assert.throws(
      () => parseInvocation([...args, "--agent", agent]),
      /requires --login-file/,
    );
    const options = parseInvocation([
      ...args,
      "--agent",
      agent,
      "--login-file",
      "/private/login",
    ]).options;
    assert.equal(options["login-file"], "/private/login");
    assert.equal(options["mount-codex-auth"], false);
    assert.equal(options["copy-agy-auth"], false);
  }
  assert.throws(() => parseInvocation(args), /requires run --agent/);
  assert.throws(
    () => parseInvocation([...args, "--agent", "agy", "--mount-codex-auth"]),
    /cannot share another agent's credentials/,
  );
  assert.throws(
    () =>
      parseInvocation([
        "start",
        "--name",
        "sample",
        "--agent",
        "codex",
        "--use-host-login",
      ]),
    /requires run --agent/,
  );
  assert.throws(
    () =>
      parseInvocation([
        "run",
        "--name",
        "sample",
        "--agent",
        "claude",
        "--login-file",
        "/private/login",
      ]),
    /requires --use-host-login/,
  );
});

test("--exec preserves command arguments and separates launcher flags", () => {
  const parsed = parseInvocation([
    "run",
    "--name",
    "test",
    "--herdr",
    "--exec",
    "printf",
    "%s",
    "a b",
    "--help",
  ]);
  assert.equal(parsed.options.herdr, true);
  assert.deepEqual(parsed.argv, ["printf", "%s", "a b", "--help"]);
  assert.throws(
    () => parseInvocation(["run", "--name", "test", "--exec"]),
    /requires a command/,
  );
  assert.throws(
    () =>
      parseInvocation([
        "run",
        "--name",
        "test",
        "--agent",
        "codex",
        "--prompt",
        "test",
        "--exec",
        "echo",
      ]),
    /cannot combine/,
  );
});

test("management commands and help stay explicit", () => {
  assert.equal(parseInvocation(["--help"]).command, "help");
  assert.equal(parseInvocation(["stop", "--name", "ac-test"]).name, "ac-test");
  assert.equal(
    parseInvocation(["stop", "--name", "cs-legacy"]).name,
    "cs-legacy",
  );
  assert.throws(() => parseInvocation(["exec", "echo"]), /--exec/);
  assert.throws(
    () => parseInvocation(["run", "--name", "test", "--agent", "unknown"]),
    /Unknown agent/,
  );
});

test("CLI selections launch the requested executable without implicit host-state mounts", () => {
  for (const [selection, executable, image] of [
    [undefined, "bash", "base"],
    ["codex", "codex", "codex"],
    ["claude", "claude", "claude"],
    ["opencode", "opencode", "opencode"],
    ["agy", "agy", "agy"],
  ] as const)
    fixture((root) => {
      const runtime = fakeRuntime(root);
      const codex = join(root, ".codex"),
        skills = join(root, ".agents", "skills");
      for (const path of [
        codex,
        skills,
        join(root, ".claude"),
        join(root, ".gemini", "antigravity-cli"),
        join(root, ".config", "opencode"),
        join(root, ".local", "share", "opencode"),
      ])
        mkdirSync(path, { recursive: true });
      symlinkSync(skills, join(codex, "skills"));
      writeFileSync(join(codex, "auth.json"), "{}\n");
      writeFileSync(join(root, ".claude.json"), "{}\n");
      execFileSync(
        process.execPath,
        [
          join(ROOT, "packages/cli/src/sandbox.ts"),
          "run",
          "--name",
          "agent-test",
          "--home",
          root,
          "--detach",
          ...(selection ? ["--agent", selection] : []),
        ],
        { env: runtime.env, stdio: ["ignore", "pipe", "pipe"] },
      );
      const calls = runtime.calls();
      const launch = calls.find((args) => args[0] === "run")!;
      assert.match(
        launch.at(-1)!,
        new RegExp(
          `^agent-sandbox:${image}-v[0-9]+[.][0-9]+[.][0-9]+-(arm64|x64)-[a-f0-9]{64}$`,
        ),
      );
      assert.deepEqual(
        launch.flatMap((arg, index) =>
          arg === "--volume" ? [launch[index + 1]] : [],
        ),
        [],
        `${executable} must not implicitly mount host state`,
      );
      const workload = calls.find(
        (args) => args[0] === "exec" && args[2] === "hc" && args[3] === "run",
      )!;
      assert.equal(
        workload[workload.indexOf("--") + 1],
        executable,
        `${selection ?? "default"} must launch ${executable}`,
      );
      if (selection === "agy")
        assert.deepEqual(workload.slice(workload.indexOf("--") + 1), [
          "agy",
          "--dangerously-skip-permissions",
        ]);
    });
});

test("host state and skills are opt-in independently of agent selection", () =>
  fixture((root) => {
    const work = join(root, "work");
    const codex = join(root, ".codex");
    const skills = join(root, ".agents", "skills");
    for (const path of [work, codex, skills])
      mkdirSync(path, { recursive: true });
    symlinkSync(skills, join(codex, "skills"));
    const auth = join(codex, "auth.json");
    writeFileSync(auth, "{}\n");
    assert.deepEqual([...mountPlan(undefined, root).keys()], []);
    assert.deepEqual(
      [...mountPlan(undefined, root, { "mount-codex-auth": true }).keys()],
      [auth],
    );
    assert.deepEqual([...mountPlan(work, root).keys()], [work]);
    assert.deepEqual(
      new Set(mountPlan(work, root, { "mount-codex-auth": true }).keys()),
      new Set([work, auth]),
    );
    const selected = mountPlan(work, root, {
      "mount-codex-auth": true,
      "mount-skills": true,
    });
    assert.deepEqual(new Set(selected.keys()), new Set([work, auth, skills]));
    assert.equal(selected.get(skills)?.readonly, true);
    assert.deepEqual(
      parseInvocation(["run", "--name", "test", "--agent", "codex"]).options
        .volume,
      [],
    );
    const explicit = parseInvocation([
      "run",
      "--name",
      "test",
      "--agent",
      "codex",
      "--mount-codex-auth",
      "--mount-skills",
    ]).options;
    assert.equal(explicit["mount-codex-auth"], true);
    assert.equal(explicit["mount-skills"], true);
    assert.throws(
      () => parseInvocation(["run", "--name", "test", "--volume", "all"]),
      /--volume requires/,
    );
  }));

test("named persistent lifecycle and independent terminals have explicit targets", () => {
  assert.throws(() => parseInvocation(["run"]), /--name is required/);
  assert.throws(
    () => parseInvocation(["--agent", "codex"]),
    /Choose a command/,
  );
  assert.throws(
    () => parseInvocation(["shell", "feature"]),
    /Unexpected argument/,
  );
  assert.throws(
    () => parseInvocation(["attach", "--name", "feature"]),
    /requires --terminal/,
  );
  assert.throws(
    () =>
      parseInvocation([
        "attach",
        "--name",
        "feature",
        "--terminal",
        "elsewhere\/t1",
      ]),
    /--terminal must/,
  );
  assert.throws(
    () => parseInvocation(["shell", "--name", "feature", "--volume", "codex"]),
    /chosen at creation/,
  );
  const parsed = parseInvocation([
    "run",
    "--name",
    "feature",
    "-d",
    "--rm",
    "--agent",
    "codex",
    "--hc-session",
    "review",
  ]);
  assert.equal(parsed.options.detach, true);
  assert.equal(parsed.options.rm, true);
  assert.equal(parsed.options.herdr, true);
  assert.equal(parsed.options["hc-session"], "review");
  assert.equal(
    parseInvocation([
      "shell",
      "--name",
      "feature",
      "--herdr-space",
      "feature/sp1",
    ]).options["herdr-space"],
    "feature/sp1",
  );
  assert.throws(
    () =>
      parseInvocation([
        "run",
        "--name",
        "feature",
        "--herdr-space",
        "other/sp1",
      ]),
    /machine-scoped space/,
  );
  assert.equal(parseInvocation(["run", "--name", "feature"]).options.rm, false);
  assert.deepEqual(
    parseInvocation([
      "shell",
      "--name",
      "feature",
      "--exec",
      "printf",
      "%s",
      "literal; $(x)",
    ]).argv,
    ["printf", "%s", "literal; $(x)"],
  );
});
