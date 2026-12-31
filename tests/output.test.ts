import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { copyRuntime } from "../packages/cli/src/runtime-files.ts";
import { ROOT } from "../packages/cli/src/sandbox.ts";
import { runtimePlatform } from "./runtime-platform.ts";

const cli = join(ROOT, "packages/cli/src/sandbox.ts");

function fixture(fn: (root: string, env: NodeJS.ProcessEnv) => void) {
  const root = mkdtempSync(join(tmpdir(), "sandbox-json-"));
  try {
    const bin = join(root, "bin");
    mkdirSync(bin);
    writeFileSync(join(bin, "package.json"), '{"type":"commonjs"}');
    const runtime = `#!${process.execPath}
const fs = require('node:fs'), cp = require('node:child_process');
const args = process.argv.slice(2);
fs.appendFileSync(process.env.JSON_TEST_LOG, JSON.stringify(args) + '\\n');
const name = 'json-test';
if (args[0] === 'system') {
  const state = process.env.JSON_TEST_SYSTEM_STATE;
  if (args[1] === 'status' && state && !fs.existsSync(state)) process.exit(1);
  if (args[1] === 'start' && process.env.JSON_TEST_SYSTEM_START_FAIL) {
    console.error('Fixture could not register the Apple Container service');
    process.exit(7);
  }
  if (args[1] === 'start' && state) fs.writeFileSync(state, 'running');
}
else if (args[0] === 'inspect') console.log(JSON.stringify([{configuration:{id:name,labels:process.env.JSON_TEST_LABELS ? JSON.parse(process.env.JSON_TEST_LABELS) : {'dev.agent-container.managed':'true','dev.agent-container.herdr':'false','dev.agent-container.checkout':'/workspace'}}}]));
else if (args[0] === 'image' && args[1] === 'save') {
  fs.writeFileSync(args[args.indexOf('--output')+1], JSON.stringify({image:args.at(-1),context:process.env.DOCKER_CONTEXT,host:process.env.DOCKER_HOST}));
}
else if (args[0] === 'image' && args[1] === 'inspect') {
  if (process.env.JSON_TEST_INSPECT_EXIT) process.exit(Number(process.env.JSON_TEST_INSPECT_EXIT));
  if (args.at(-1).startsWith(process.env.JSON_TEST_MISSING_IMAGE ?? '!') && !fs.existsSync(process.env.JSON_TEST_BUILT_IMAGE)) {
    console.error('Error: image not found: ' + args.at(-1));
    process.exit(1);
  }
  const profile = /^agent-sandbox:(base|codex|opencode|claude|agy)-v[0-9]+[.][0-9]+[.][0-9]+-(arm64|x64)-[a-f0-9]{64}$/.exec(args.at(-1));
  const digest = args.at(-1) === 'fixture/requested:dev' ? 'sha256:requested' : profile && 'sha256:' + profile[1];
  if (!digest) { console.error('Unexpected image reference: ' + args.at(-1)); process.exit(8); }
  console.log(digest + ' linux/arm64');
}
else if (args[0] === 'build' && process.env.JSON_TEST_BUILT_IMAGE) {
  fs.writeFileSync(process.env.JSON_TEST_BUILT_IMAGE, args[args.indexOf('--tag')+1]);
  if (process.env.JSON_TEST_BUILD_CONTEXT) {
    const path = require('node:path');
    const context = args.at(-1);
    const archive = args.find((arg) => arg.startsWith('OS_ARCHIVE=')).slice('OS_ARCHIVE='.length);
    fs.writeFileSync(process.env.JSON_TEST_BUILD_CONTEXT, JSON.stringify({
      context, archive,
      files: fs.readdirSync(context, {recursive:true}).filter((file) => fs.statSync(path.join(context,file)).isFile()).sort(),
      contents: fs.readFileSync(path.join(context,archive),'utf8'),
    }));
  }
  console.log('image build output');
}
else if (args[0] === 'ls') console.log(process.env.JSON_TEST_LIST ?? JSON.stringify([{configuration:{id:name,labels:{'dev.agent-container.managed':'true'},private:'must not leak'},status:{state:'running'}},{configuration:{id:'legacy',labels:{'dev.codex-sandbox.managed':'true'}},status:{state:'stopped'}},{configuration:{id:'unrelated',labels:{}},status:{state:'running'}},{configuration:{id:'boolean-label',labels:{'dev.agent-container.managed':true}},status:{state:'running'}}]));
else if (args[0] === 'exec') {
  if (args[1] === '--user') process.exit(0);
  const at = args.indexOf(name), command = args.slice(at + 1);
  if (args[1] === '-i' && command[3] === 'import-login') {
    const credential = fs.readFileSync(0);
    if (process.env.JSON_TEST_LOGIN_FAIL) {
      process.stderr.write(credential);
      process.exit(7);
    }
    fs.writeFileSync(process.env.JSON_TEST_LOGIN_GUEST, credential);
  } else if (args[1] === '-i' && command[3] === 'copy-agy-auth') {
    const credential = fs.readFileSync(0);
    if (process.env.JSON_TEST_AGY_COPY_FAIL) {
      process.stderr.write(credential);
      process.exit(7);
    }
    fs.writeFileSync(process.env.JSON_TEST_AGY_GUEST, credential);
  } else if (command[0] === 'hc') {
    if (command[1] === 'run') console.log(JSON.stringify({address:'t7'}));
    else if (command[1] === 'ls') console.log(JSON.stringify({terminals:[{address:'t7',name:'fixture'}],extra:'preserved'}));
  } else if (command[0] !== 'mkdir') {
    const child = cp.spawnSync(command[0], command.slice(1), {stdio:'inherit'});
    process.exit(child.status ?? 1);
  }
} else console.log('runtime progress');
`;
    writeFileSync(join(bin, "container"), runtime, { mode: 0o755 });
    writeFileSync(join(bin, "docker"), runtime, { mode: 0o755 });
    writeFileSync(
      join(bin, "trivy"),
      `#!${process.execPath}
const fs = require('node:fs'), args = process.argv.slice(2);
fs.appendFileSync(process.env.JSON_TEST_LOG, JSON.stringify(['trivy',...args]) + '\\n');
if (args[0] === 'version') {
  if (process.env.JSON_TEST_VERSION_EXIT) process.exit(Number(process.env.JSON_TEST_VERSION_EXIT));
  console.log(JSON.stringify({Version:'fixture',VulnerabilityDB:{UpdatedAt:'after-scan'}})); process.exit(0);
}
if (args[0] === 'convert') {
  console.log('native policy table');
  process.exit(process.env.JSON_TEST_MIXED && args.at(-1).includes('-codex-') ? 7 : process.env.JSON_TEST_FINDING ? 42 : 0);
}
if (args[0] === 'image') fs.appendFileSync(process.env.JSON_TEST_LOG, JSON.stringify(['archive',JSON.parse(fs.readFileSync(args[args.indexOf('--input')+1],'utf8'))]) + '\\n');
if (process.env.JSON_TEST_SCANNER_EXIT) process.exit(Number(process.env.JSON_TEST_SCANNER_EXIT));
fs.writeFileSync(args[args.indexOf('--output')+1], JSON.stringify({Results:[]}));
console.log('scanner progress');
`,
      { mode: 0o755 },
    );
    const log = join(root, "calls.jsonl");
    writeFileSync(log, "");
    fn(root, {
      ...process.env,
      DOCKER_HOST: "",
      DOCKER_CONTEXT: "",
      NODE_OPTIONS: runtimePlatform("darwin"),
      PATH: `${bin}:${process.env.PATH}`,
      XDG_CACHE_HOME: join(root, "cache"),
      JSON_TEST_LOG: log,
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

function invoke(args: string[], env: NodeJS.ProcessEnv, input?: string) {
  return spawnSync(process.execPath, [cli, ...args], {
    env,
    input,
    encoding: "utf8",
  });
}

function readCalls(env: NodeJS.ProcessEnv): string[][] {
  return readFileSync(env.JSON_TEST_LOG!, "utf8")
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

function copyImageInputs(root: string, ...extra: string[]) {
  copyRuntime(root);
  for (const file of extra) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    copyFileSync(join(ROOT, file), join(root, file));
  }
}

function mockApko(root: string) {
  writeFileSync(
    join(root, "bin", "apko"),
    `#!${process.execPath}
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const args = process.argv.slice(2), out = args.at(-1);
fs.appendFileSync(process.env.JSON_TEST_LOG, JSON.stringify(['apko', ...args]) + '\\n');
const digest = crypto.createHash('sha256').update(out).digest('hex');
const blobs = path.join(out, 'blobs', 'sha256');
fs.mkdirSync(blobs, { recursive: true });
fs.writeFileSync(path.join(blobs, digest), out);
fs.writeFileSync(path.join(out, 'index.json'), JSON.stringify({layers:[{digest:'sha256:'+digest,mediaType:'application/vnd.oci.image.layer.v1.tar+gzip'}]}));
`,
    { mode: 0o755 },
  );
}

test("default image identity tracks common and profile-specific build inputs, not the CLI version", () =>
  fixture((root, env) => {
    copyImageInputs(root);
    writeFileSync(
      join(root, "package.json"),
      '{"type":"module","version":"0.0.1"}',
    );

    const tag = (
      profile: string,
      extraEnv: NodeJS.ProcessEnv = {},
      method = "imageInputDigest",
    ) =>
      execFileSync(
        process.execPath,
        [
          "--input-type=module",
          "-e",
          `import { ${method} } from ${JSON.stringify(join(root, "packages/cli/src/build-os.ts"))}; console.log(${method}(process.argv[1]));`,
          profile,
        ],
        { encoding: "utf8", env: { ...env, ...extraEnv } },
      ).trim();
    const base = tag("base");
    const codex = tag("codex");
    assert.match(
      tag("base", {}, "defaultImage"),
      /^agent-sandbox:base-v\d+\.\d+\.\d+-(arm64|x64)-[a-f0-9]{64}$/,
    );
    assert.match(
      tag("codex", {}, "defaultImage"),
      /^agent-sandbox:codex-v\d+\.\d+\.\d+-(arm64|x64)-[a-f0-9]{64}$/,
    );
    const builder = join(root, "packages/cli/src/build-os.ts");
    const originalBuilder = readFileSync(builder, "utf8");
    writeFileSync(
      builder,
      `${originalBuilder}\n// changed image builder fixture\n`,
    );
    assert.notEqual(tag("base"), base);
    assert.notEqual(tag("codex"), codex);
    writeFileSync(builder, originalBuilder);

    writeFileSync(
      join(root, "package.json"),
      '{"type":"module","version":"999.0.0"}',
    );
    assert.equal(tag("base"), base);
    assert.equal(tag("codex"), codex);
    const hostLock = join(root, "mise.lock");
    const original = readFileSync(hostLock, "utf8");
    const unrelatedChange = original.replace(
      /(\[\[tools\.biome\]\]\nversion = )"[^"]+"/,
      '$1"999.0.0"',
    );
    assert.notEqual(unrelatedChange, original);
    writeFileSync(hostLock, unrelatedChange);
    assert.equal(tag("base"), base);
    const builderChange = original.replace(
      /(\[\[tools\.apko\]\]\nversion = )"[^"]+"/,
      '$1"999.0.0"',
    );
    assert.notEqual(builderChange, original);
    writeFileSync(hostLock, builderChange);
    assert.notEqual(tag("base"), base);
    writeFileSync(hostLock, original);
    writeFileSync(
      join(root, "packages/cli/image/tools/codex/pnpm-lock.yaml"),
      "changed codex lock",
    );
    assert.equal(tag("base"), base);
    const changedCodex = tag("codex");
    assert.notEqual(changedCodex, codex);
    assert.throws(
      () => tag("codex", {}, "defaultImage"),
      /Image inputs changed for codex without a version bump/,
    );
    const versionsPath = join(root, "packages/cli/image/versions.json");
    const versions = JSON.parse(readFileSync(versionsPath, "utf8"));
    const bump = join(root, "scripts/image-versions.ts");
    copyFileSync(join(ROOT, "scripts/image-versions.ts"), bump);
    execFileSync(process.execPath, [bump, "--bump"], { env });
    const updated = JSON.parse(readFileSync(versionsPath, "utf8"));
    const [major, minor, patch] = versions.codex.version.split(".").map(BigInt);
    const bumpedVersion = `${major}.${minor}.${patch + 1n}`;
    assert.deepEqual(updated, {
      ...versions,
      codex: { digest: changedCodex, version: bumpedVersion },
    });
    execFileSync(process.execPath, [bump, "--bump"], { env });
    assert.deepEqual(JSON.parse(readFileSync(versionsPath, "utf8")), updated);
    assert.match(
      tag("codex", {}, "defaultImage"),
      new RegExp(
        `^agent-sandbox:codex-v${bumpedVersion.replaceAll(".", "[.]")}-`,
      ),
    );
    assert.equal(tag("base", { IMAGE_CODEX_VERSION: "future" }), base);
    assert.notEqual(
      tag("codex", { IMAGE_CODEX_VERSION: "future" }),
      changedCodex,
    );
    writeFileSync(
      join(root, "packages/cli/image/apko.lock.json"),
      "changed OS lock",
    );
    assert.notEqual(tag("base"), base);
    assert.notEqual(tag("codex"), changedCodex);
  }));

test("only development tasks mark sandboxes for checkout cleanup", () =>
  fixture((root, env) => {
    const args = [
      "run",
      "--name",
      "json-test",
      "--home",
      root,
      "--detach",
      "--json",
    ];
    const ordinary = { ...env, AGENT_SANDBOX_DEV_ROOT: join(root, "deleted") };
    assert.equal(invoke(args, ordinary).status, 0);
    const marked = invoke([...args, "--development-root", root], env);
    assert.equal(marked.status, 0, marked.stderr);
    const invalid = invoke(
      [...args, "--development-root", join(root, "missing")],
      env,
    );
    assert.notEqual(invalid.status, 0);
    assert.match(invalid.stdout, /existing directory/);
    const runs = readCalls(env).filter((call) => call[0] === "run");
    assert.equal(runs.length, 2);
    assert.ok(
      !runs[0].some((arg) =>
        arg.startsWith("dev.agent-container.development-root="),
      ),
    );
    assert.ok(
      runs[1].includes(
        `dev.agent-container.development-root=${realpathSync(root)}`,
      ),
    );
  }));

test("run does not build or launch after an image inspection error", () =>
  fixture((root, env) => {
    const result = invoke(
      ["run", "--name", "json-test", "--detach", "--json"],
      {
        ...env,
        JSON_TEST_INSPECT_EXIT: "7",
        JSON_TEST_BUILT_IMAGE: join(root, "built-image"),
      },
    );
    assert.equal(result.status, 7, result.stderr);
    const calls = readCalls(env);
    assert.ok(
      calls.some(
        ([command, operation]) =>
          command === "image" && operation === "inspect",
      ),
    );
    assert.ok(
      !calls.some(([command]) => command === "build" || command === "run"),
    );
  }));

test("run builds its missing bundled profile and reuses the built image", () =>
  fixture((root, env) => {
    env.JSON_TEST_MISSING_IMAGE = "agent-sandbox:agy-";
    env.JSON_TEST_BUILT_IMAGE = join(root, "built-image");
    mockApko(root);
    const calls = (): string[][] => readCalls(env);
    try {
      const launch = () =>
        invoke(
          [
            "run",
            "--name",
            "json-test",
            "--agent",
            "agy",
            "--detach",
            "--json",
          ],
          env,
        );
      const cold = launch();
      assert.equal(cold.status, 0, cold.stderr);
      assert.equal(JSON.parse(cold.stdout).data.name, "json-test");
      assert.match(cold.stderr, /image build output/);
      const warm = launch();
      assert.equal(warm.status, 0, warm.stderr);
      const custom = invoke(
        [
          "run",
          "--name",
          "json-test",
          "--image",
          "fixture/requested:dev",
          "--detach",
          "--json",
        ],
        env,
      );
      assert.equal(custom.status, 0, custom.stderr);
      assert.deepEqual(
        calls()
          .filter(([command]) => ["image", "build", "run"].includes(command))
          .map((args) => [
            args[0],
            args[0] === "build"
              ? args[args.indexOf("--target") + 1]
              : args.at(-1),
          ]),
        [
          ["image", readFileSync(env.JSON_TEST_BUILT_IMAGE!, "utf8")],
          ["build", "agy"],
          ["run", readFileSync(env.JSON_TEST_BUILT_IMAGE!, "utf8")],
          ["image", readFileSync(env.JSON_TEST_BUILT_IMAGE!, "utf8")],
          ["run", readFileSync(env.JSON_TEST_BUILT_IMAGE!, "utf8")],
          ["run", "fixture/requested:dev"],
        ],
      );
      assert.match(
        readFileSync(env.JSON_TEST_BUILT_IMAGE!, "utf8"),
        /^agent-sandbox:agy-v\d+\.\d+\.\d+-(arm64|x64)-[a-f0-9]{64}$/,
      );
    } finally {
      const apko = calls().find(([command]) => command === "apko");
      const build = calls().find(([command]) => command === "build");
      if (apko)
        rmSync(apko[apko.indexOf("--sbom-path") + 1], {
          recursive: true,
          force: true,
        });
      const archive = build?.find((arg) => arg.startsWith("OS_ARCHIVE="));
      if (archive)
        rmSync(join(ROOT, archive.slice("OS_ARCHIVE=".length)), {
          force: true,
        });
    }
  }));

test("packaged builds stage only release image inputs and write generated artifacts outside the release", () =>
  fixture((root, env) => {
    const release = join(root, "release");
    copyImageInputs(release);
    writeFileSync(join(release, "package.json"), '{"type":"module"}');
    writeFileSync(join(release, ".agent-sandbox-release"), "");
    writeFileSync(join(release, "unrelated-private-file"), "not a build input");

    mockApko(root);
    env.HOME = root;
    env.JSON_TEST_BUILT_IMAGE = join(root, "built-image");
    env.JSON_TEST_BUILD_CONTEXT = join(root, "context.json");
    const result = spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `import { buildOS, buildImage } from ${JSON.stringify(join(release, "packages/cli/src/build-os.ts"))}; buildImage({profile:"base"}, buildOS());`,
      ],
      { env, encoding: "utf8" },
    );
    assert.equal(result.status, 0, result.stderr);
    const { context, archive, files, contents } = JSON.parse(
      readFileSync(env.JSON_TEST_BUILD_CONTEXT, "utf8"),
    );
    assert.notEqual(context, release);
    assert.throws(() => statSync(context), /ENOENT/);
    assert.throws(() => statSync(join(release, ".artifacts")), /ENOENT/);
    assert.ok(files.includes("Dockerfile"));
    assert.ok(files.includes("packages/cli/image/apko.lock.json"));
    assert.ok(files.includes("packages/cli/image/tools/codex/pnpm-lock.yaml"));
    assert.ok(files.includes(archive));
    assert.ok(!files.includes("unrelated-private-file"));
    assert.equal(
      readFileSync(
        join(
          env.XDG_CACHE_HOME!,
          "agent-sandbox/build",
          archive.split("/").at(-1),
        ),
        "utf8",
      ),
      contents,
    );
  }));

test("Antigravity login is copied only when requested and never passed as a mount or argument", () =>
  fixture((root, env) => {
    const home = realpathSync(root);
    const directory = join(home, ".gemini", "antigravity-cli");
    const guest = join(home, "guest-token");
    mkdirSync(directory, { recursive: true });
    const credential = JSON.stringify({
      auth_method: "consumer",
      token: { access_token: "fake-agy-credential" },
    });
    writeFileSync(join(directory, "antigravity-oauth-token"), credential, {
      mode: 0o600,
    });
    const args = [
      "run",
      "--agent",
      "agy",
      "--name",
      "json-test",
      "--home",
      home,
      "--detach",
      "--json",
    ];
    env.JSON_TEST_AGY_GUEST = guest;
    assert.equal(invoke(args, env).status, 0);
    assert.throws(() => readFileSync(guest), { code: "ENOENT" });
    const result = invoke([...args, "--use-host-login"], env);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(readFileSync(guest, "utf8"), credential);
    const log = readFileSync(env.JSON_TEST_LOG!, "utf8");
    assert.doesNotMatch(
      log + result.stdout + result.stderr,
      /fake-agy-credential/,
    );
    const calls = log
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as string[]);
    const runs = calls.filter(([command]) => command === "run");
    assert.ok(!runs[0].includes("AGY_CLI_FORCE_FILE_TOKEN_STORAGE=true"));
    assert.ok(runs[1].includes("AGY_CLI_FORCE_FILE_TOKEN_STORAGE=true"));
    assert.ok(!runs[1].includes("--volume"));
    const copy = calls.findIndex((args) => args.includes("copy-agy-auth"));
    assert.ok(copy > calls.indexOf(runs[1]));
    assert.equal(
      calls[copy].at(-1),
      join(directory, "antigravity-oauth-token"),
    );
    assert.ok(
      calls
        .slice(copy + 1)
        .some((args) => args[0] === "exec" && args.includes("agy")),
    );
  }));

test("explicit login files are imported only for the selected agent without credential arguments or output", () =>
  fixture((root, env) => {
    const home = realpathSync(root);
    const file = join(home, "login-file");
    const guest = join(home, "guest-login");
    env.JSON_TEST_LOGIN_GUEST = guest;
    for (const [agent, credential, expected] of [
      [
        "claude",
        "synthetic-setup-token",
        '{"env":{"CLAUDE_CODE_OAUTH_TOKEN":"synthetic-setup-token"}}',
      ],
      [
        "opencode",
        '[{"credential":"synthetic-export"}]',
        '[{"credential":"synthetic-export"}]',
      ],
    ]) {
      writeFileSync(file, credential, { mode: 0o600 });
      const args = [
        "run",
        "--agent",
        agent,
        "--name",
        "json-test",
        "--home",
        home,
        "--detach",
        "--json",
      ];
      assert.equal(invoke(args, env).status, 0);
      assert.throws(() => readFileSync(guest), { code: "ENOENT" });
      const result = invoke(
        [...args, "--use-host-login", "--login-file", file],
        env,
      );
      assert.equal(result.status, 0, result.stderr);
      assert.equal(readFileSync(guest, "utf8"), expected);
      const log = readFileSync(env.JSON_TEST_LOG!, "utf8");
      assert.doesNotMatch(
        log + result.stdout + result.stderr,
        /synthetic-(setup-token|export)/,
      );
      rmSync(guest);
    }
  }));

test("login import failures delete the guest and redact the credential", () =>
  fixture((root, env) => {
    const home = realpathSync(root);
    const file = join(home, "login-file");
    writeFileSync(file, "synthetic-failure-token", { mode: 0o600 });
    env.JSON_TEST_LOGIN_FAIL = "1";
    const result = invoke(
      [
        "run",
        "--agent",
        "claude",
        "--use-host-login",
        "--login-file",
        file,
        "--name",
        "json-test",
        "--home",
        home,
        "--detach",
        "--json",
      ],
      env,
    );
    assert.equal(result.status, 1);
    assert.match(
      JSON.parse(result.stdout).error.message,
      /Could not import the claude login/,
    );
    assert.doesNotMatch(
      result.stdout + result.stderr,
      /synthetic-failure-token/,
    );
    const calls = readCalls(env);
    assert.deepEqual(calls.at(-1), ["delete", "--force", "json-test"]);
  }));

test("an insecure login file or overlapping login mount fails before guest creation", () =>
  fixture((root, env) => {
    const home = realpathSync(root);
    const file = join(home, "login-file");
    writeFileSync(file, "synthetic-token", { mode: 0o644 });
    chmodSync(file, 0o644);
    const args = [
      "run",
      "--agent",
      "claude",
      "--use-host-login",
      "--login-file",
      file,
      "--name",
      "json-test",
      "--home",
      home,
      "--detach",
      "--json",
    ];
    const insecure = invoke(args, env);
    assert.equal(insecure.status, 1);
    assert.match(
      JSON.parse(insecure.stdout).error.message,
      /private, regular file/,
    );
    chmodSync(file, 0o600);
    writeFileSync(file, "[]");
    const empty = invoke(
      args.map((arg) => (arg === "claude" ? "opencode" : arg)),
      env,
    );
    assert.equal(empty.status, 1);
    assert.match(
      JSON.parse(empty.stdout).error.message,
      /private, regular file/,
    );
    writeFileSync(file, "synthetic-token");
    const mapping = join(home, "share");
    mkdirSync(mapping);
    const overlap = invoke(
      [...args, "--volume", `${mapping}:${join(home, ".claude")}:rw`],
      env,
    );
    assert.equal(overlap.status, 1);
    assert.match(
      JSON.parse(overlap.stdout).error.message,
      /Mounts cannot overlap/,
    );
    assert.equal(readFileSync(env.JSON_TEST_LOG!, "utf8"), "");
  }));

test("an explicitly selected login file must be outside every shared host directory", () =>
  fixture((root, env) => {
    const home = realpathSync(root);
    const shared = join(home, "shared");
    mkdirSync(shared);
    const file = join(shared, "login");
    writeFileSync(file, "synthetic-token", { mode: 0o600 });
    const result = invoke(
      [
        "run",
        "--agent",
        "claude",
        "--use-host-login",
        "--login-file",
        file,
        "--name",
        "json-test",
        "--home",
        home,
        "--detach",
        "--json",
        "--volume",
        `${shared}:/reference:ro`,
      ],
      env,
    );
    assert.equal(result.status, 1);
    assert.match(
      JSON.parse(result.stdout).error.message,
      /Login file cannot be inside a shared host directory/,
    );
    execFileSync("git", ["init", "-q", shared]);
    const checkout = invoke(
      [
        "run",
        "--agent",
        "claude",
        "--use-host-login",
        "--login-file",
        file,
        "--name",
        "json-test",
        "--home",
        home,
        "--detach",
        "--json",
        "--mount-git",
        shared,
      ],
      env,
    );
    assert.equal(checkout.status, 1);
    assert.match(
      JSON.parse(checkout.stdout).error.message,
      /Login file cannot be inside a shared host directory/,
    );
    assert.equal(readFileSync(env.JSON_TEST_LOG!, "utf8"), "");
  }));

test("explicit login paths resolve directory aliases but reject a symlinked file", () =>
  fixture((root, env) => {
    const home = realpathSync(root);
    const directory = join(home, "credentials");
    const alias = join(home, "alias");
    mkdirSync(directory);
    symlinkSync(directory, alias);
    const file = join(directory, "login");
    writeFileSync(file, "synthetic-token", { mode: 0o600 });
    const symlink = join(directory, "linked-login");
    symlinkSync(file, symlink);
    env.JSON_TEST_LOGIN_GUEST = join(home, "guest-login");
    const args = [
      "run",
      "--agent",
      "claude",
      "--use-host-login",
      "--name",
      "json-test",
      "--home",
      home,
      "--detach",
      "--json",
    ];
    const linked = invoke([...args, "--login-file", symlink], env);
    assert.equal(linked.status, 1);
    assert.match(
      JSON.parse(linked.stdout).error.message,
      /private, regular file/,
    );
    assert.equal(readFileSync(env.JSON_TEST_LOG!, "utf8"), "");
    const result = invoke([...args, "--login-file", join(alias, "login")], env);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(
      readFileSync(env.JSON_TEST_LOGIN_GUEST, "utf8"),
      '{"env":{"CLAUDE_CODE_OAUTH_TOKEN":"synthetic-token"}}',
    );
  }));

test("a failed Antigravity login copy cleans up the new sandbox without exposing the login", () =>
  fixture((root, env) => {
    const directory = join(root, ".gemini", "antigravity-cli");
    mkdirSync(directory, { recursive: true });
    writeFileSync(
      join(directory, "antigravity-oauth-token"),
      JSON.stringify({
        auth_method: "consumer",
        token: { access_token: "fake-copy-failure" },
      }),
    );
    env.JSON_TEST_AGY_COPY_FAIL = "1";
    const result = invoke(
      [
        "run",
        "--agent",
        "agy",
        "--copy-agy-auth",
        "--name",
        "json-test",
        "--home",
        root,
        "--detach",
        "--json",
      ],
      env,
    );
    assert.equal(result.status, 1);
    assert.match(
      JSON.parse(result.stdout).error.message,
      /Could not copy the Antigravity login/,
    );
    assert.doesNotMatch(result.stdout + result.stderr, /fake-copy-failure/);
    const calls = readCalls(env);
    assert.deepEqual(calls.at(-1), ["delete", "--force", "json-test"]);
    assert.ok(
      !calls.some((args) => args[0] === "exec" && args.includes("agy")),
    );
  }));

test("Antigravity login copying rejects symlinked tokens and mounts that overlap guest or host login state", () =>
  fixture((root, env) => {
    const directory = join(root, ".gemini", "antigravity-cli");
    const path = join(directory, "antigravity-oauth-token");
    mkdirSync(directory, { recursive: true });
    const token = join(root, "standalone-token");
    writeFileSync(
      token,
      JSON.stringify({
        auth_method: "consumer",
        token: { access_token: "fake-agy-credential" },
      }),
    );
    const args = [
      "run",
      "--agent",
      "agy",
      "--copy-agy-auth",
      "--name",
      "json-test",
      "--home",
      root,
      "--detach",
      "--json",
    ];
    symlinkSync(token, path);
    const alias = invoke(args, env);
    assert.equal(alias.status, 1);
    assert.match(
      JSON.parse(alias.stdout).error.message,
      /regular local token file/,
    );
    rmSync(path);
    copyFileSync(token, path);
    const share = join(root, "share");
    mkdirSync(share);
    for (const volume of [
      `${directory}:/shared:ro`,
      `${share}:${realpathSync(directory)}:rw`,
    ]) {
      const result = invoke([...args, "--volume", volume], env);
      assert.equal(result.status, 1);
      assert.match(
        JSON.parse(result.stdout).error.message,
        /Mounts cannot overlap Antigravity state/,
      );
    }
    assert.equal(readFileSync(env.JSON_TEST_LOG!, "utf8"), "");
  }));

test("run and start boot a stopped Apple Container service and reuse a running one", () => {
  for (const command of ["run", "start"]) {
    fixture((root, env) => {
      env.JSON_TEST_SYSTEM_STATE = join(root, "container-service");
      const launch = (subcommand: string) =>
        invoke([subcommand, "--name", "json-test", "--detach", "--json"], env);
      assert.equal(launch(command).status, 0);
      assert.equal(launch(command === "run" ? "start" : "run").status, 0);
      const calls = readCalls(env);
      assert.deepEqual(calls.slice(0, 2), [
        ["system", "status"],
        ["system", "start", "--disable-kernel-install"],
      ]);
      assert.equal(
        calls.filter(
          ([group, action]) => group === "system" && action === "start",
        ).length,
        1,
      );
      assert.equal(
        calls.filter(
          ([group, action]) => group === "system" && action === "status",
        ).length,
        2,
      );
    });
  }
});

test("service startup failure reports the runtime diagnostic and never starts the guest", () =>
  fixture((root, env) => {
    env.JSON_TEST_SYSTEM_STATE = join(root, "container-service");
    env.JSON_TEST_SYSTEM_START_FAIL = "1";
    const result = invoke(
      ["run", "--name", "json-test", "--detach", "--json"],
      env,
    );
    assert.equal(result.status, 7);
    assert.match(
      JSON.parse(result.stdout).error.message,
      /Fixture could not register the Apple Container service/,
    );
    const calls = readFileSync(env.JSON_TEST_LOG!, "utf8").trim().split("\n");
    assert.ok(calls.every((line) => JSON.parse(line)[0] === "system"));
  }));

test("palette management lists only managed sandboxes belonging to the selected integration", () =>
  fixture((root, env) => {
    env.JSON_TEST_SYSTEM_STATE = join(root, "container-service");
    const managed = { "dev.agent-container.managed": "true" };
    const endpoint = "unix:///tmp/fixture-rex.sock";
    const rex = {
      "dev.agent-container.rex-session": "session:example",
      "dev.agent-container.rex-server": endpoint,
    };
    const entry = (id: string, state: string, labels: object) => ({
      configuration: { id, labels },
      status: { state },
    });
    env.JSON_TEST_LIST = JSON.stringify([
      entry("running-rex", "running", { ...managed, ...rex }),
      entry("stopped-rex", "stopped", {
        ...managed,
        ...rex,
        "dev.agent-container.rex-server": "unix:///tmp/other-rex.sock",
      }),
      entry("stopped-herdr", "stopped", {
        ...managed,
        "dev.agent-container.herdr": "true",
      }),
      entry("plain", "running", managed),
      entry("unmanaged", "running", rex),
    ]);
    const list = (mode: string) => {
      const result = invoke(["palette-sandboxes", mode, "--json"], env);
      assert.equal(result.status, 0, result.stderr);
      return JSON.parse(result.stdout).data.sandboxes;
    };
    assert.deepEqual(list("--rex"), [
      { name: "running-rex", state: "running" },
      { name: "stopped-rex", state: "stopped" },
    ]);
    assert.deepEqual(list("--herdr"), [
      { name: "stopped-herdr", state: "stopped" },
    ]);
    env.AGENT_SANDBOX_REX_PREVIEW = "1";
    env.REX_SERVER = endpoint;
    assert.deepEqual(list("--rex"), [
      { name: "running-rex", state: "running" },
    ]);
    assert.equal(readFileSync(env.JSON_TEST_SYSTEM_STATE, "utf8"), "running");
  }));

test("palette context resolves an explicit checkout without starting a runtime", () =>
  fixture((root, env) => {
    const checkout = join(root, "Palette Project");
    const folder = join(checkout, "src");
    mkdirSync(folder, { recursive: true });
    execFileSync("git", ["init", "-q", checkout]);
    const data = (options: string[] = []) => {
      const response = invoke(["palette-context", "--json", ...options], env);
      assert.equal(response.status, 0, response.stderr);
      return JSON.parse(response.stdout).data;
    };
    const context = data([`--mount-git=${folder}`]);
    assert.equal(context.checkout, realpathSync(checkout));
    assert.match(context.name, /^palette-project-[0-9a-f]{8}$/);
    assert.deepEqual(
      context.programs.map((entry: { id: string }) => entry.id),
      ["shell", "codex", "opencode", "claude", "agy"],
    );
    assert.equal(context.git, undefined);
    Object.assign(env, {
      AGENT_SANDBOX_REX_PREVIEW: "1",
      CONTAINER_DNS: "192.0.2.1",
      GIT_AUTHOR_NAME: "Test Author",
      GIT_AUTHOR_EMAIL: "author@example.invalid",
      GIT_COMMITTER_NAME: "Test Committer",
      GIT_COMMITTER_EMAIL: "committer@example.invalid",
    });
    const rex = data([`--mount-git=${folder}`]);
    assert.equal(rex.defaults.cpus, "4");
    assert.equal(rex.defaults.memory, "4G");
    assert.equal(rex.defaults.dns, "192.0.2.1");
    assert.deepEqual(rex.git, {
      GIT_AUTHOR_NAME: "Test Author",
      GIT_AUTHOR_EMAIL: "author@example.invalid",
      GIT_COMMITTER_NAME: "Test Committer",
      GIT_COMMITTER_EMAIL: "committer@example.invalid",
    });
    assert.deepEqual(data().git, {});
    assert.equal(data().checkout, null);
    assert.equal(data([`--mount-git=${join(root, "missing")}`]).checkout, null);
    assert.equal(readFileSync(env.JSON_TEST_LOG!, "utf8"), "");
  }));

test("palette checkout discovery finds home projects and linked worktrees", () =>
  fixture((root, env) => {
    const home = realpathSync(root);
    const main = join(home, "Projects", "api");
    const linked = join(home, "Worktrees", "api-feature");
    mkdirSync(join(home, "Projects"));
    mkdirSync(join(home, "Worktrees"));
    execFileSync("git", ["init", "-q", main]);
    execFileSync("git", [
      "-C",
      main,
      "worktree",
      "add",
      "--orphan",
      "-qb",
      "feature",
      linked,
    ]);

    for (const name of [
      ".hidden/repo",
      "Projects/node_modules/repo",
      "Library/repo",
      "Projects/api/nested",
    ]) {
      const folder = join(home, name);
      mkdirSync(folder, { recursive: true });
      execFileSync("git", ["init", "-q", folder]);
    }
    const bare = join(home, "Projects", "bare.git");
    execFileSync("git", ["init", "-q", "--bare", bare]);
    const stale = join(home, "Projects", "stale");
    mkdirSync(stale);
    writeFileSync(join(stale, ".git"), "gitdir: /missing/gitdir\n");
    symlinkSync(main, join(home, "checkout-alias"));

    const result = invoke(["palette-checkouts", "--json"], {
      ...env,
      HOME: home,
    });
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout).data, {
      root: home,
      checkouts: [
        { title: "Projects/api", path: main },
        { title: "Projects/api/nested", path: join(main, "nested") },
        { title: "Worktrees/api-feature", path: linked },
      ],
    });
    assert.equal(readFileSync(env.JSON_TEST_LOG!, "utf8"), "");
  }));

test("palette checkout discovery limits results to the selected search folder", () =>
  fixture((root, env) => {
    const home = realpathSync(root);
    const searchFolder = join(home, "Selected folder");
    const checkout = join(searchFolder, "example");
    mkdirSync(searchFolder);
    execFileSync("git", ["init", "-q", checkout]);
    execFileSync("git", ["init", "-q", join(home, "outside")]);
    const list = (folder: string) =>
      invoke(["palette-checkouts", "--project-root", folder, "--json"], {
        ...env,
        HOME: home,
      });
    const result = list(searchFolder);
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout).data, {
      root: searchFolder,
      checkouts: [{ title: "example", path: checkout }],
    });
    const missing = list(join(home, "missing"));
    assert.equal(missing.status, 1);
    assert.match(
      JSON.parse(missing.stdout).error.message,
      /checkout search folder/,
    );
  }));

test("palette checkout cache is reused, refreshed, and expires without authorizing stale mounts", () =>
  fixture((root, env) => {
    const home = realpathSync(root);
    const first = join(home, "first");
    const added = join(home, "added");
    const later = join(home, "later");
    const list = (...args: string[]) => {
      const result = invoke(["palette-checkouts", "--json", ...args], {
        ...env,
        HOME: home,
      });
      assert.equal(result.status, 0, result.stderr);
      return JSON.parse(result.stdout).data.checkouts;
    };
    execFileSync("git", ["init", "-q", first]);
    assert.deepEqual(list(), [{ path: first, title: "first" }]);
    rmSync(first, { recursive: true });
    execFileSync("git", ["init", "-q", added]);
    assert.deepEqual(list(), [{ path: first, title: "first" }]);
    const stale = invoke(["palette-context", "--mount-git", first, "--json"], {
      ...env,
      HOME: home,
    });
    assert.equal(stale.status, 0, stale.stderr);
    assert.equal(JSON.parse(stale.stdout).data.checkout, null);
    assert.deepEqual(list("--refresh"), [{ path: added, title: "added" }]);
    // Expire the cached listing and prove that the next load scans again.
    const cache = join(env.XDG_CACHE_HOME!, "agent-sandbox", "checkouts");
    const expired = new Date(Date.now() - 25 * 60 * 60 * 1000);
    for (const file of readdirSync(cache))
      utimesSync(join(cache, file), expired, expired);
    execFileSync("git", ["init", "-q", later]);
    assert.deepEqual(list(), [
      { path: added, title: "added" },
      { path: later, title: "later" },
    ]);
    const library = join(home, "Library", "repo");
    mkdirSync(library, { recursive: true });
    execFileSync("git", ["init", "-q", library]);
    assert.deepEqual(list("--project-root", home), [
      { path: added, title: "added" },
      { path: later, title: "later" },
      { path: library, title: "Library/repo" },
    ]);
    assert.deepEqual(list(), [
      { path: added, title: "added" },
      { path: later, title: "later" },
    ]);
  }));

test("palette checkout discovery skips invalid repositories and still visits their children", () =>
  fixture((root, env) => {
    const home = realpathSync(root);
    const broken = join(home, "broken");
    const nested = join(broken, "nested");
    const bare = join(home, "bare");
    mkdirSync(nested, { recursive: true });
    writeFileSync(join(broken, ".git"), "invalid gitfile\n");
    execFileSync("git", ["init", "-q", nested]);
    execFileSync("git", ["init", "-q", "--bare", join(bare, ".git")]);

    const result = invoke(["palette-checkouts", "--json"], {
      ...env,
      HOME: home,
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.deepEqual(JSON.parse(result.stdout).data.checkouts, [
      { path: nested, title: "broken/nested" },
    ]);
  }));

test("palette checkout discovery separates independent nested repos from both Git submodule layouts", () =>
  fixture((root, env) => {
    const home = realpathSync(root);
    const parent = join(home, "superproject");
    const independent = join(parent, "nested");
    execFileSync("git", ["init", "-q", "--object-format=sha1", parent]);
    execFileSync("git", ["init", "-q", independent]);

    for (const name of ["embedded", "legacy"]) {
      const path = `modules/${name}`;
      execFileSync("git", ["init", "-q", join(parent, path)]);
      const git = (...args: string[]) =>
        execFileSync("git", ["-C", parent, ...args], { stdio: "pipe" });
      git("config", "-f", ".gitmodules", `submodule.${name}.path`, path);
      git(
        "config",
        "-f",
        ".gitmodules",
        `submodule.${name}.url`,
        `./${name}.git`,
      );
      git(
        "update-index",
        "--add",
        "--cacheinfo",
        `160000,0123456789012345678901234567890123456789,${path}`,
      );
      if (name === "embedded") git("submodule", "absorbgitdirs", "--", path);
    }
    assert.ok(statSync(join(parent, "modules/embedded/.git")).isFile());
    assert.ok(statSync(join(parent, "modules/legacy/.git")).isDirectory());

    const result = invoke(["palette-checkouts", "--json"], {
      ...env,
      HOME: home,
    });
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout).data.checkouts, [
      { path: parent, title: "superproject" },
      { path: independent, title: "superproject/nested" },
    ]);
  }));

test("creation resolves host checkout identities and explicit overrides without writing Git config", () =>
  fixture((root, inherited) => {
    const work = join(root, "checkout");
    const env = { ...inherited };
    for (const key of Object.keys(env))
      if (key.startsWith("GIT_")) delete env[key];
    delete env.EMAIL;
    env.GIT_CONFIG_NOSYSTEM = "1";
    env.GIT_CONFIG_GLOBAL = join(root, "global.gitconfig");
    const git = (...args: string[]) =>
      execFileSync("git", args, { env, encoding: "utf8" });
    git("init", "-q", work);
    const metadata = git("-C", work, "rev-parse", "--absolute-git-dir").trim();
    writeFileSync(
      env.GIT_CONFIG_GLOBAL,
      `[includeIf "gitdir:${metadata}"]\n  path = ${join(root, "identity.gitconfig")}\n`,
    );
    writeFileSync(
      join(root, "identity.gitconfig"),
      "[user]\n  name = Checkout User\n  email = checkout@example.invalid\n",
    );
    writeFileSync(join(root, "empty.gitconfig"), "");
    const config = readFileSync(join(metadata, "config"), "utf8");
    const hostIdentity = {
      GIT_AUTHOR_NAME: "Host Author",
      GIT_AUTHOR_EMAIL: "author@example.invalid",
      GIT_COMMITTER_NAME: "Host Committer",
      GIT_COMMITTER_EMAIL: "committer@example.invalid",
    };
    const cases = [
      {
        mount: true,
        flags: [],
        extra: {
          GIT_AUTHOR_DATE: "not-a-date",
          GIT_COMMITTER_DATE: "not-a-date",
        },
        expected: [
          "Checkout User",
          "checkout@example.invalid",
          "Checkout User",
          "checkout@example.invalid",
        ],
      },
      {
        mount: true,
        flags: [],
        extra: hostIdentity,
        expected: [
          "Host Author",
          "author@example.invalid",
          "Host Committer",
          "committer@example.invalid",
        ],
      },
      {
        mount: true,
        flags: [
          "--git-name",
          "Override User",
          "--git-email",
          "override@example.invalid",
        ],
        extra: hostIdentity,
        expected: [
          "Override User",
          "override@example.invalid",
          "Override User",
          "override@example.invalid",
        ],
      },
      {
        mount: true,
        flags: ["--git-name", "Name Override"],
        extra: {},
        expected: [
          "Name Override",
          "checkout@example.invalid",
          "Name Override",
          "checkout@example.invalid",
        ],
      },
      {
        mount: true,
        flags: ["--git-email", "email-override@example.invalid"],
        extra: {},
        expected: [
          "Checkout User",
          "email-override@example.invalid",
          "Checkout User",
          "email-override@example.invalid",
        ],
      },
      {
        mount: true,
        flags: [],
        extra: { GIT_CONFIG_GLOBAL: join(root, "empty.gitconfig") },
        expected: [],
      },
      { mount: false, flags: [], extra: hostIdentity, expected: [] },
      {
        mount: false,
        flags: [
          "--git-name",
          "Explicit User",
          "--git-email",
          "explicit@example.invalid",
        ],
        extra: {},
        expected: [
          "Explicit User",
          "explicit@example.invalid",
          "Explicit User",
          "explicit@example.invalid",
        ],
      },
    ];
    for (const scenario of cases) {
      writeFileSync(env.JSON_TEST_LOG!, "");
      const result = invoke(
        [
          "run",
          "--name",
          "json-test",
          "--home",
          root,
          "--detach",
          "--json",
          ...(scenario.mount ? ["--mount-git", work] : []),
          ...scenario.flags,
        ],
        { ...env, ...scenario.extra },
      );
      assert.equal(result.status, 0, result.stderr);
      assert.equal(JSON.parse(result.stdout).ok, true);
      const launch = readCalls(env).find((args) => args[0] === "run")!;
      const variables = launch.flatMap((arg, i) =>
        arg === "--env" ? [launch[i + 1]] : [],
      );
      const keys = [
        "GIT_AUTHOR_NAME",
        "GIT_AUTHOR_EMAIL",
        "GIT_COMMITTER_NAME",
        "GIT_COMMITTER_EMAIL",
      ];
      assert.deepEqual(
        variables.filter((value) =>
          keys.some((key) => value.startsWith(key + "=")),
        ),
        scenario.expected.map((value, i) => `${keys[i]}=${value}`),
      );
      assert.equal(readFileSync(join(metadata, "config"), "utf8"), config);
      if (scenario.mount && !scenario.expected.length)
        assert.match(result.stderr, /Host Git identity.*unavailable/);
    }
  }));

test("JSON help, version, skill and parsing failures need no runtime", () => {
  const env = { ...process.env, PATH: "" };
  for (const [flag, command] of [
    ["--help", "help"],
    ["--version", "version"],
    ["--skill", "skill"],
  ]) {
    const result = invoke([flag, "--json"], env);
    assert.equal(result.status, 0, result.stderr);
    const output = JSON.parse(result.stdout);
    assert.equal(output.command, command);
    assert.equal(output.ok, true);
    if (command === "version") assert.equal(output.data.name, "agent-sandbox");
    else assert.ok(output.data.text.length > 100);
  }
  const error = invoke(["run", "--json", "--unknown"], env);
  assert.equal(error.status, 1);
  assert.equal(JSON.parse(error.stdout).ok, false);
  assert.match(JSON.parse(error.stdout).error.message, /Unknown option/);
  for (const args of [
    ["run", "--name", "bad/name", "--agent", "codex", "--prompt", "--json"],
    ["run", "--name", "bad/name", "--exec", "echo", "--json"],
    ["run", "--name", "--json"],
    ["status", "--", "--json"],
  ]) {
    const literal = invoke(args, env);
    assert.equal(literal.status, 1);
    assert.equal(literal.stdout, "");
  }
});

test("JSON lifecycle results stay structured and invalid interactive requests have no effects", () =>
  fixture((root, env) => {
    for (const args of [
      ["run", "--name", "json-test", "--json"],
      ["start", "--name", "json-test", "--json"],
      ["shell", "--name", "json-test", "--json"],
      ["attach", "--name", "json-test", "--terminal", "t7", "--json"],
      [
        "shell",
        "--name",
        "json-test",
        "--json",
        "--herdr-space",
        "json-test/sp1",
        "--exec",
        "echo",
        "hi",
      ],
    ]) {
      const result = invoke(args, env);
      assert.equal(result.status, 1);
      assert.equal(JSON.parse(result.stdout).ok, false);
      assert.match(
        JSON.parse(result.stdout).error.message,
        args[0] === "attach"
          ? /--json cannot attach interactively/
          : /--json managed launches require --detach/,
      );
    }
    assert.equal(readFileSync(env.JSON_TEST_LOG!, "utf8"), "");
    for (const command of ["run", "start", "shell"]) {
      const result = invoke(
        [
          command,
          "--name",
          "json-test",
          "--json",
          "--detach",
          ...(command === "run" ? ["--home", root] : []),
        ],
        env,
      );
      assert.equal(result.status, 0, result.stderr);
      assert.deepEqual(JSON.parse(result.stdout), {
        command,
        ok: true,
        exit_code: 0,
        data: {
          name: "json-test",
          detached: true,
          terminal: "t7",
          address: "json-test/t7",
        },
      });
    }
    const list = invoke(["status", "--json"], env);
    assert.equal(list.status, 0, list.stderr);
    assert.deepEqual(JSON.parse(list.stdout).data, {
      sandboxes: [
        { name: "json-test", state: "running" },
        { name: "legacy", state: "stopped" },
      ],
    });
    const terminals = invoke(
      ["terminals", "--name", "json-test", "--json"],
      env,
    );
    assert.equal(terminals.status, 0, terminals.stderr);
    assert.equal(JSON.parse(terminals.stdout).data.extra, "preserved");
    assert.equal(JSON.parse(terminals.stdout).data.terminals[0].address, "t7");
    for (const command of ["stop", "delete"]) {
      const result = invoke([command, "--name", "json-test", "--json"], env);
      assert.equal(result.status, 0, result.stderr);
      assert.equal(JSON.parse(result.stdout).data.name, "json-test");
    }
    const normal = invoke(["shell", "--name", "json-test", "--detach"], env);
    assert.equal(normal.status, 0, normal.stderr);
    assert.equal(normal.stdout, "t7\n");
  }));

test("guest access requires an exact current or legacy ownership label", () =>
  fixture((_root, env) => {
    for (const [labels, accepted] of [
      [{ "dev.agent-container.managed": "true" }, true],
      [{ "dev.codex-sandbox.managed": "true" }, true],
      [{ "dev.agent-container.managed": "false" }, false],
      [{ "dev.agent-container.managed": true }, false],
      [{}, false],
    ] as const) {
      writeFileSync(env.JSON_TEST_LOG!, "");
      const result = invoke(["terminals", "--name", "json-test", "--json"], {
        ...env,
        JSON_TEST_LABELS: JSON.stringify(labels),
      });
      assert.equal(result.status, accepted ? 0 : 1, result.stderr);
      const output = JSON.parse(result.stdout);
      assert.equal(output.ok, accepted);
      if (accepted)
        assert.deepEqual(output.data.terminals, [
          { address: "t7", name: "fixture" },
        ]);
      else {
        assert.match(
          output.error.message,
          /Guest is not owned by this launcher/,
        );
        const calls = readCalls(env);
        assert.ok(
          !calls.some((args) => args[0] === "exec"),
          "unowned guests must not be executed",
        );
      }
    }
  }));

function mockPodman(env: NodeJS.ProcessEnv) {
  const id = "a".repeat(64);
  writeFileSync(
    join(env.PATH!.split(":")[0], "podman"),
    `#!${process.execPath}
const fs = require('node:fs');
const [mode, action, ...args] = process.argv.slice(2);
fs.appendFileSync(process.env.JSON_TEST_LOG, JSON.stringify([mode, action, ...args]) + '\\n');
if (mode !== '--remote=false') process.exit(125);
if (action === 'info') console.log(process.env.PODMAN_TEST_ROOTLESS || 'true');
if (action === 'create') console.log('${id}');
if (action === 'start' && process.env.PODMAN_TEST_START_FAIL) process.exit(125);
if (action === 'stop' && process.env.PODMAN_TEST_STOP_FAIL) process.exit(125);
if (action === 'rm' && process.env.PODMAN_TEST_REMOVE_FAIL) process.exit(17);
if (action === 'exec' && args.includes('/dev/net/tun') && process.env.PODMAN_TEST_TUN_DENIED) process.exit(1);
if (action === 'container') console.log(JSON.stringify([{
  Id: '${id}', Name: process.env.PODMAN_TEST_NAME || 'json-test',
  HostConfig: {AutoRemove: process.env.PODMAN_TEST_AUTO_REMOVE === 'true'},
  Config: {Labels: JSON.parse(process.env.PODMAN_TEST_LABELS || '{}')},
}]));
if (action === 'exec' && args.includes('hc')) console.log(JSON.stringify({terminals: []}));
`,
    { mode: 0o755 },
  );
  env.NODE_OPTIONS = runtimePlatform("linux", 1000);
  env.CONTAINER_HOST = "unix:///invalid-fixture-remote.sock";
  const calls = (): string[][] => readCalls(env);
  return { id, calls };
}

test("Podman creation uses local keep-id and removes the created ID when start fails", () =>
  fixture((root, env) => {
    const { id, calls } = mockPodman(env);
    env.PODMAN_TEST_START_FAIL = "true";
    const result = invoke(
      [
        "run",
        "--name",
        "json-test",
        "--home",
        root,
        "--image",
        "fixture:1",
        "--publish",
        "8080:80",
        "--json",
        "--exec",
        "true",
      ],
      env,
    );
    assert.equal(result.status, 125, result.stderr);
    assert.equal(JSON.parse(result.stdout).exit_code, 125);
    const [info, create, start, remove] = calls();
    assert.deepEqual(info.slice(0, 2), ["--remote=false", "info"]);
    assert.equal(create[1], "create");
    for (const [flag, value] of [
      ["--userns", "keep-id:uid=1000,gid=1000"],
      ["--user", "1000:1000"],
      ["--publish", "127.0.0.1:8080:80"],
    ])
      assert.equal(create[create.indexOf(flag) + 1], value);
    assert.equal(create[create.indexOf("--device") + 1], "/dev/net/tun");
    assert.equal(
      create[create.indexOf("--security-opt") + 1],
      "unmask=/proc/*",
    );
    assert.ok(create.includes("--pull=never"));
    assert.ok(create.includes("--http-proxy=false"));
    assert.ok(
      !create.some((arg) =>
        [
          "--privileged",
          "--masked-path",
          "--read-only-path",
          "label=disable",
        ].includes(arg),
      ),
    );
    assert.deepEqual(start, ["--remote=false", "start", id]);
    assert.deepEqual(remove, [
      "--remote=false",
      "rm",
      "--force",
      "--ignore",
      id,
    ]);
  }));

test("Podman checks TUN as the workload user and cleans up on denial", () =>
  fixture((root, env) => {
    const { id, calls } = mockPodman(env);
    env.PODMAN_TEST_TUN_DENIED = "true";
    const result = invoke(
      [
        "run",
        "--name",
        "json-test",
        "--home",
        root,
        "--image",
        "fixture:1",
        "--json",
        "--exec",
        "true",
      ],
      env,
    );
    assert.equal(result.status, 1, result.stderr);
    assert.match(
      JSON.parse(result.stdout).error.message,
      /read\/write access to \/dev\/net\/tun.*--no-nested-containers/,
    );
    const probe = calls().find((call) => call[1] === "exec")!;
    assert.deepEqual(probe.slice(0, 3), ["--remote=false", "exec", id]);
    assert.deepEqual(calls().at(-1), [
      "--remote=false",
      "rm",
      "--force",
      "--ignore",
      id,
    ]);
  }));

test("Podman trusts only the shared checkout in the guest's Git config", () =>
  fixture((root, env) => {
    const { calls } = mockPodman(env);
    const checkout = join(root, "shared checkout");
    const home = join(root, "guest");
    mkdirSync(home);
    execFileSync("git", ["init", "-q", checkout]);
    const result = invoke(
      [
        "run",
        "--name",
        "json-test",
        "--home",
        home,
        "--image",
        "fixture:1",
        "--mount-git",
        checkout,
        "--exec",
        "true",
      ],
      env,
    );
    assert.equal(result.status, 0, result.stderr);
    const [, create] = calls();
    const gitEnv: NodeJS.ProcessEnv = {
      HOME: home,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_TEST_ASSUME_DIFFERENT_OWNER: "1",
      PATH: process.env.PATH,
    };
    const status = (dir: string) =>
      spawnSync("git", ["-C", dir, "status", "--porcelain"], { env: gitEnv });
    assert.equal(status(checkout).status, 128);
    for (const [index, arg] of create.entries()) {
      if (create[index - 1] !== "--env" || !arg.startsWith("GIT_CONFIG_"))
        continue;
      const separator = arg.indexOf("=");
      gitEnv[arg.slice(0, separator)] = arg.slice(separator + 1);
    }
    assert.equal(status(checkout).status, 0);
    const other = join(root, "other");
    execFileSync("git", ["init", "-q", other]);
    assert.equal(status(other).status, 128);
  }));

test("Podman rejects checkout names that Git interprets as a trust wildcard", () =>
  fixture((root, env) => {
    const { calls } = mockPodman(env);
    const checkout = join(root, "*");
    execFileSync("git", ["init", "-q", checkout]);
    const result = invoke(
      [
        "run",
        "--name",
        "json-test",
        "--home",
        root,
        "--mount-git",
        checkout,
        "--exec",
        "true",
      ],
      env,
    );
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /safe.directory wildcard/);
    assert.deepEqual(calls(), []);
  }));

test("opting out of nesting keeps Podman defaults and checkout ownership", () =>
  fixture((root, env) => {
    const { calls } = mockPodman(env);
    env.PODMAN_TEST_TUN_DENIED = "true";
    const result = invoke(
      [
        "run",
        "--name",
        "json-test",
        "--home",
        root,
        "--image",
        "fixture:1",
        "--no-nested-containers",
        "--exec",
        "true",
      ],
      env,
    );
    assert.equal(result.status, 0, result.stderr);
    const [, create] = calls();
    assert.ok(create.includes("keep-id:uid=1000,gid=1000"));
    assert.ok(!create.some((arg) => arg.startsWith("GIT_CONFIG_")));
    for (const arg of [
      "--device",
      "--security-opt",
      "--tmpfs",
      "STORAGE_DRIVER=vfs",
    ])
      assert.ok(!create.includes(arg));
  }));

test("Podman cleanup failure preserves the startup error and reports the guest ID", () =>
  fixture((root, env) => {
    const { id } = mockPodman(env);
    const result = invoke(
      [
        "run",
        "--name",
        "json-test",
        "--home",
        root,
        "--image",
        "fixture:1",
        "--json",
        "--exec",
        "true",
      ],
      {
        ...env,
        PODMAN_TEST_START_FAIL: "true",
        PODMAN_TEST_REMOVE_FAIL: "true",
      },
    );
    assert.equal(result.status, 125);
    const output = JSON.parse(result.stdout);
    assert.equal(output.exit_code, 125);
    assert.match(output.error.message, /podman --remote=false start/);
    assert.ok(result.stderr.includes(`Could not remove guest ${id}`));
  }));

test("Podman stop removes only disposable guests by inspected ID", () =>
  fixture((_root, env) => {
    const { id, calls } = mockPodman(env);
    env.PODMAN_TEST_LABELS = '{"dev.agent-container.managed":"true"}';
    const args = ["stop", "--name", "json-test", "--json"];
    const stop = ["--remote=false", "stop", id];
    const persistent = invoke(args, env);
    assert.equal(persistent.status, 0, persistent.stderr);
    assert.deepEqual(calls().slice(2), [stop]);

    writeFileSync(env.JSON_TEST_LOG!, "");
    env.PODMAN_TEST_AUTO_REMOVE = "true";
    const disposable = invoke(args, env);
    assert.equal(disposable.status, 0, disposable.stderr);
    assert.deepEqual(calls().slice(2), [
      stop,
      ["--remote=false", "rm", "--ignore", id],
    ]);
  }));

test("Podman stop preserves failures and never removes a guest after a failed stop", () =>
  fixture((_root, env) => {
    const { calls } = mockPodman(env);
    env.PODMAN_TEST_LABELS = '{"dev.agent-container.managed":"true"}';
    env.PODMAN_TEST_AUTO_REMOVE = "true";
    const args = ["stop", "--name", "json-test", "--json"];
    const failed = invoke(args, { ...env, PODMAN_TEST_STOP_FAIL: "true" });
    assert.equal(failed.status, 125, failed.stderr);
    assert.ok(!calls().some((call) => call[1] === "rm"));
    const cleanup = invoke(args, { ...env, PODMAN_TEST_REMOVE_FAIL: "true" });
    assert.equal(cleanup.status, 17, cleanup.stderr);
    assert.equal(JSON.parse(cleanup.stdout).exit_code, 17);
  }));

test("Podman rejects foreign names, legacy labels and a non-rootless engine", () =>
  fixture((_root, env) => {
    const { id, calls } = mockPodman(env);
    const args = ["delete", "--name", "json-test", "--json"];
    const root = invoke(args, {
      ...env,
      NODE_OPTIONS: runtimePlatform("linux", 0),
    });
    assert.equal(root.status, 1, root.stderr);
    assert.match(JSON.parse(root.stdout).error.message, /non-root user/);
    assert.equal(readFileSync(env.JSON_TEST_LOG!, "utf8"), "");
    for (const overrides of [
      { PODMAN_TEST_ROOTLESS: "false" },
      { PODMAN_TEST_LABELS: '{"dev.codex-sandbox.managed":"true"}' },
      {
        PODMAN_TEST_NAME: "different",
        PODMAN_TEST_LABELS: '{"dev.agent-container.managed":"true"}',
      },
    ]) {
      writeFileSync(env.JSON_TEST_LOG!, "");
      const result = invoke(args, { ...env, ...overrides });
      assert.equal(result.status, 1, result.stderr);
      assert.match(
        JSON.parse(result.stdout).error.message,
        /local rootless Podman|not owned by this launcher/,
      );
      assert.ok(!calls().some((args) => args[1] === "rm"));
    }
    const result = invoke(args, {
      ...env,
      PODMAN_TEST_LABELS: '{"dev.agent-container.managed":"true"}',
    });
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(calls().at(-1), ["--remote=false", "rm", "--force", id]);
  }));

test("Podman keeps the guest until Herdr Core removes its exact registration", () =>
  fixture((root, env) => {
    const { id, calls } = mockPodman(env);
    const engine = join(root, "bin", "podman");
    env.PODMAN_TEST_LABELS = JSON.stringify({
      "dev.agent-container.managed": "true",
      "dev.agent-container.herdr": "true",
      "dev.agent-container.hc-podman": engine,
      "dev.agent-container.hc-session": "original-core",
    });
    env.PODMAN_TEST_AUTO_REMOVE = "true";
    writeFileSync(
      join(root, "bin", "hc"),
      `#!${process.execPath}
const args = process.argv.slice(2);
if (process.env.HC_SESSION !== 'original-core') process.exit(99);
if (args[1] === 'ls') console.log(JSON.stringify({machines: [{name:'json-test', via:true, target:process.env.TEST_TARGET}]}));
else if (args[1] === 'rm') process.exit(process.env.TEST_CORE_DOWN ? 17 : 0);
else process.exit(98);
`,
      { mode: 0o755 },
    );
    const command = (verb: string) =>
      invoke([verb, "--name", "json-test", "--json"], env);
    const via = (target: string) =>
      `'${engine}' '--remote=false' 'exec' '-i' '${target}' 'sh' '-c'`;
    env.TEST_TARGET = via("json-test");
    assert.match(
      command("delete").stdout,
      /Refusing to remove a different hc transport/,
    );
    env.TEST_TARGET = via(id);
    env.TEST_CORE_DOWN = "true";
    assert.equal(command("delete").status, 17);
    assert.equal(command("stop").status, 17);
    assert.ok(!calls().some((call) => ["rm", "stop"].includes(call[1])));
    delete env.TEST_CORE_DOWN;
    assert.equal(command("delete").status, 0);
    assert.deepEqual(calls().at(-1), [
      "--remote=false",
      "rm",
      "--force",
      "--ignore",
      id,
    ]);
  }));

test("Podman restart migrates only the saved legacy Herdr registration", () =>
  fixture((root, env) => {
    const { id, calls } = mockPodman(env);
    const via = (target: string) =>
      `'${join(root, "bin", "podman")}' '--remote=false' 'exec' '-i' '${target}' 'sh' '-c'`;
    env.PODMAN_TEST_LABELS = JSON.stringify({
      "dev.agent-container.managed": "true",
      "dev.agent-container.herdr": "true",
      "dev.agent-container.hc-via": via("json-test"),
    });
    writeFileSync(
      join(root, "bin", "hc"),
      `#!${process.execPath}
const args = process.argv.slice(2);
if (args[1] === 'ls') console.log(JSON.stringify({machines:[{name:'json-test',via:true,target:process.env.TEST_TARGET}]}));
else require('node:fs').appendFileSync(process.env.JSON_TEST_LOG, JSON.stringify(args) + '\\n');
`,
      { mode: 0o755 },
    );
    const start = (target: string, saved = via("json-test")) =>
      invoke(["start", "--name", "json-test", "--exec", "true"], {
        ...env,
        TEST_TARGET: target,
        PODMAN_TEST_LABELS: JSON.stringify({
          ...JSON.parse(env.PODMAN_TEST_LABELS!),
          "dev.agent-container.hc-via": saved,
        }),
      });
    const edits = () => calls().filter(([cmd]) => cmd === "machine");
    assert.equal(start(via("different")).status, 1);
    assert.equal(start("unrelated-transport", "unrelated-transport").status, 1);
    assert.deepEqual(edits(), []);
    const result = start(via("json-test"));
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(edits(), [
      ["machine", "rm", "json-test"],
      ["machine", "add", "--name", "json-test", "--via", via(id)],
    ]);
  }));

test("Podman Herdr workloads require a registration for the inspected guest", () =>
  fixture((root, env) => {
    const { id, calls } = mockPodman(env);
    env.PODMAN_TEST_LABELS = JSON.stringify({
      "dev.agent-container.managed": "true",
      "dev.agent-container.herdr": "true",
      "dev.agent-container.hc-podman": "stale-podman-path",
    });
    writeFileSync(
      join(root, "bin", "hc"),
      `#!${process.execPath}
const args = process.argv.slice(2);
if (args[0] === 'machine' && args[1] === 'ls') {
  console.log(JSON.stringify({machines: [{name:'json-test', via:true, target:process.env.TEST_TARGET}]}));
} else if (args[0] === 'run') {
  require('node:fs').appendFileSync(process.env.JSON_TEST_LOG, JSON.stringify(args) + '\\n');
  console.log(JSON.stringify({address:'json-test/t7'}));
} else process.exit(91);
`,
      { mode: 0o755 },
    );
    delete env.HC_TERMINAL_ID;
    const shell = (target: string, engine = join(root, "bin", "podman")) =>
      invoke(["shell", "--name", "json-test", "--detach", "--json"], {
        ...env,
        TEST_TARGET: `'${engine}' '--remote=false' 'exec' '-i' '${target}' 'sh' '-c'`,
      });
    for (const result of [
      shell("b".repeat(64)),
      shell(id, "stale-podman-path"),
    ]) {
      assert.equal(result.status, 1, result.stderr);
      assert.match(result.stdout, /transport does not match sandbox/);
    }
    assert.equal(
      calls().some(([cmd]) => cmd === "run"),
      false,
    );
    const result = shell(id);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(JSON.parse(result.stdout).data.address, "json-test/t7");
    assert.ok(calls().some(([cmd]) => cmd === "run"));
  }));

test("failed Herdr registration deletes only its new container and preserves existing machines", () =>
  fixture((root, env) => {
    writeFileSync(
      join(root, "bin", "hc"),
      `#!${process.execPath}
const fs = require('node:fs'), args = process.argv.slice(2);
fs.appendFileSync(process.env.JSON_TEST_LOG, JSON.stringify(['hc', ...args]) + '\\n');
if (args[0] === 'machine' && args[1] === 'ls') {
  console.log(JSON.stringify({machines: process.env.JSON_TEST_REGISTRATION === 'conflict' ? [{name:'json-test',via:true,target:'existing-transport'}] : [{name:'unrelated',via:true,target:'preserved-transport'}]}));
} else if (args[0] === 'machine' && args[1] === 'add') {
  console.error('fixture registration failed'); process.exit(17);
} else if (args[0] === 'machine' && args[1] === 'rm') process.exit(0);
else { console.error('Unexpected hc command'); process.exit(91); }
`,
      { mode: 0o755 },
    );
    for (const [scenario, status] of [
      ["conflict", 1],
      ["add-failure", 17],
    ] as const) {
      writeFileSync(env.JSON_TEST_LOG!, "");
      const result = invoke(
        [
          "run",
          "--name",
          "json-test",
          "--home",
          root,
          "--herdr",
          "--hc-session",
          "fixture-session",
          "--detach",
          "--json",
        ],
        {
          ...env,
          JSON_TEST_REGISTRATION: scenario,
          JSON_TEST_LABELS: JSON.stringify({
            "dev.agent-container.managed": "true",
            "dev.agent-container.herdr": "true",
            "dev.agent-container.checkout": "/workspace",
          }),
        },
      );
      assert.equal(result.status, status, result.stderr);
      const output = JSON.parse(result.stdout);
      assert.equal(output.ok, false);
      assert.match(
        output.error.message,
        scenario === "conflict"
          ? /already exists with another transport/
          : /Command failed: hc machine add/,
      );
      if (scenario === "add-failure")
        assert.match(result.stderr, /fixture registration failed/);
      const calls = readCalls(env);
      assert.equal(calls.filter((args) => args[0] === "run").length, 1);
      assert.deepEqual(
        calls.filter((args) => args[0] === "delete"),
        [["delete", "--force", "json-test"]],
      );
      assert.ok(
        !calls.some(
          (args) =>
            args[0] === "hc" && args[1] === "machine" && args[2] === "rm",
        ),
        "rollback must preserve existing host machines",
      );
    }
  }));

test("JSON foreground exec streams output, consumes stdin and preserves nonzero exit codes", () =>
  fixture((_root, env) => {
    const result = invoke(
      [
        "shell",
        "--name",
        "json-test",
        "--json",
        "--exec",
        process.execPath,
        "-e",
        "process.stdout.write(require('node:fs').readFileSync(0));process.stderr.write('child stderr');process.exit(7)",
      ],
      env,
      "piped input",
    );
    assert.equal(result.status, 7);
    const output = JSON.parse(result.stdout);
    assert.equal(output.exit_code, 7);
    assert.equal(output.ok, false);
    assert.equal(output.data.detached, false);
    assert.match(result.stderr, /piped input/);
    assert.match(result.stderr, /child stderr/);
    const calls: string[][] = readCalls(env);
    assert.ok(!calls.some((args) => args.includes("hc")));
    const literal = invoke(
      [
        "shell",
        "--name",
        "json-test",
        "--exec",
        process.execPath,
        "-e",
        "process.stdout.write(process.argv[1])",
        "--",
        "--json",
      ],
      env,
    );
    assert.equal(literal.status, 0, literal.stderr);
    assert.equal(literal.stdout, "--json");
  }));

test("JSON scans preserve independent reports and export the selected Docker image", () =>
  fixture((_root, env) => {
    const image = "fixture/requested:dev";
    const reports: string[] = [];
    try {
      for (const blocked of [false, true]) {
        const result = invoke(
          ["scan", "--engine", "docker", "--image", image, "--json"],
          { ...env, JSON_TEST_FINDING: blocked ? "yes" : "" },
        );
        assert.equal(result.status, blocked ? 42 : 0, result.stderr);
        const output = JSON.parse(result.stdout);
        const report: string = output.data.report;
        assert.ok(!reports.includes(report), "each invocation owns its report");
        reports.push(report);
        assert.equal(output.ok, !blocked);
        assert.match(result.stderr, /Complete report:/);
        assert.ok(readFileSync(report, "utf8").includes('"Results"'));
        const observation = JSON.parse(
          readFileSync(report.replace(/\.json$/, ".trivy.json"), "utf8"),
        );
        assert.equal(observation.observation, "post-scan-cache");
        assert.equal(observation.trivy.VulnerabilityDB.UpdatedAt, "after-scan");
      }
      const calls = readCalls(env);
      const scan = calls.find(
        (args) => args[0] === "trivy" && args[1] === "image",
      )!;
      const save = calls.find(
        (args) => args[0] === "image" && args[1] === "save",
      )!;
      assert.equal(save.at(-1), "sha256:requested");
      assert.equal(
        scan[scan.indexOf("--input") + 1],
        save[save.indexOf("--output") + 1],
      );
      assert.equal(scan[scan.indexOf("--scanners") + 1], "vuln,secret");
      assert.ok(!scan.includes("--docker-host"));
      const scannerCalls = calls
        .filter((args) => args[0] === "trivy")
        .slice(0, 3);
      assert.deepEqual(
        scannerCalls.map((args) => args[1]),
        ["image", "version", "convert"],
      );
      assert.equal(scannerCalls[2].at(-1), reports[0]);
      assert.equal(
        scannerCalls[2][scannerCalls[2].indexOf("--scanners") + 1],
        "vuln,secret",
      );
      for (const dockerEnv of [
        { DOCKER_HOST: "unix:///override.sock", DOCKER_CONTEXT: "" },
        { DOCKER_HOST: "unix:///ignored.sock", DOCKER_CONTEXT: "ssh-fixture" },
        { DOCKER_HOST: "", DOCKER_CONTEXT: "tls-fixture" },
      ]) {
        const result = invoke(
          ["scan", "--engine", "docker", "--image", image, "--json"],
          { ...env, ...dockerEnv },
        );
        assert.equal(result.status, 0, result.stderr);
        reports.push(JSON.parse(result.stdout).data.report);
        const archive = readCalls(env).findLast(
          (args) => args[0] === "archive",
        )?.[1];
        assert.deepEqual(archive, {
          image: "sha256:requested",
          context: dockerEnv.DOCKER_CONTEXT,
          host: dockerEnv.DOCKER_HOST,
        });
      }
      const failure = invoke(
        ["scan", "--engine", "docker", "--image", image, "--json"],
        { ...env, JSON_TEST_SCANNER_EXIT: "7" },
      );
      assert.equal(failure.status, 7, failure.stderr);
      assert.equal(JSON.parse(failure.stdout).data, null);
      assert.match(
        JSON.parse(failure.stdout).error.message,
        /execution failed/,
      );
      for (const report of reports)
        assert.ok(readFileSync(report, "utf8").includes('"Results"'));
      const bin = env.PATH!.split(":")[0];
      chmodSync(join(bin, "trivy"), 0o644);
      const denied = invoke(
        ["scan", "--engine", "docker", "--image", image, "--json"],
        { ...env, PATH: bin },
      );
      assert.equal(denied.status, 126, denied.stderr);
      assert.equal(JSON.parse(denied.stdout).exit_code, 126);
      rmSync(join(bin, "trivy"));
      const missing = invoke(
        ["scan", "--engine", "docker", "--image", image, "--json"],
        { ...env, PATH: bin },
      );
      assert.equal(missing.status, 127, missing.stderr);
      assert.equal(JSON.parse(missing.stdout).exit_code, 127);
      const inspectFailure = invoke(
        ["scan", "--engine", "docker", "--image", image, "--json"],
        { ...env, JSON_TEST_INSPECT_EXIT: "9" },
      );
      assert.equal(inspectFailure.status, 9, inspectFailure.stderr);
      assert.equal(JSON.parse(inspectFailure.stdout).data, null);
      for (const report of reports)
        assert.ok(readFileSync(report, "utf8").includes('"Results"'));
    } finally {
      for (const report of reports) {
        rmSync(report, { force: true });
        rmSync(report.replace(/\.json$/, ".trivy.json"), { force: true });
      }
    }
  }));

test("repository audit preserves a post-scan metadata command failure", () =>
  fixture((root, env) => {
    copyImageInputs(
      root,
      "scripts/security.ts",
      "scripts/browser-audit.ts",
      "packages/cli/src/vulnerabilities.ts",
    );
    const result = spawnSync(
      process.execPath,
      [join(root, "scripts/security.ts"), "repo"],
      {
        env: { ...env, JSON_TEST_VERSION_EXIT: "7" },
        encoding: "utf8",
      },
    );
    assert.equal(result.status, 7, result.stderr);
    const report = join(
      root,
      ".artifacts",
      readdirSync(join(root, ".artifacts")).find((name) =>
        name.startsWith("vulnerabilities-repo-"),
      )!,
    );
    assert.ok(readFileSync(report, "utf8").includes('"Results"'));
    assert.throws(() => readFileSync(report.replace(/\.json$/, ".trivy.json")));
    const calls = readCalls(env);
    const scan = calls.find((args) => args[1] === "fs")!;
    assert.equal(scan[scan.indexOf("--scanners") + 1], "vuln");
    assert.ok(!calls.some((args) => args[1] === "convert"));
  }));

test("profile scans continue after findings and preserve execution-error precedence", () =>
  fixture((root, env) => {
    copyImageInputs(
      root,
      "packages/cli/src/profiles.ts",
      "packages/cli/src/vulnerabilities.ts",
    );
    const result = spawnSync(
      process.execPath,
      [join(root, "packages/cli/src/profiles.ts"), "scan", "docker"],
      {
        env: { ...env, JSON_TEST_FINDING: "yes", JSON_TEST_MIXED: "yes" },
        encoding: "utf8",
      },
    );
    assert.equal(result.status, 7, result.stderr);
    assert.match(
      result.stderr,
      /base \(exit 42\).*codex \(exit 7\).*opencode \(exit 42\).*claude \(exit 42\).*agy \(exit 42\)/,
    );
    const calls = readCalls(env);
    assert.equal(
      calls.filter((args) => args[0] === "trivy" && args[1] === "image").length,
      5,
    );
    assert.deepEqual(
      calls
        .filter((args) => args[0] === "archive")
        .map((args) => (args[1] as unknown as { image: string }).image),
      [
        "sha256:base",
        "sha256:codex",
        "sha256:opencode",
        "sha256:claude",
        "sha256:agy",
      ],
    );
    for (const profile of ["base", "codex", "opencode", "claude", "agy"])
      assert.ok(
        readFileSync(
          join(
            root,
            ".artifacts",
            readdirSync(join(root, ".artifacts")).find(
              (name) =>
                name.startsWith(
                  `vulnerabilities-docker-agent-sandbox-${profile}-`,
                ) && !name.endsWith(".trivy.json"),
            )!,
          ),
          "utf8",
        ).includes('"Results"'),
      );
  }));
