import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { failureExitCode } from "../../../scripts/process.ts";
import { PROFILE_PACKAGES, PROFILES } from "../image/packages.ts";
import { buildImage, defaultImage, prepareBuild } from "./build-os.ts";
import { CLI_DIR } from "./paths.ts";
import { POLICY_EXIT_CODE, scanImage } from "./vulnerabilities.ts";

const [command, engine = "container"] = process.argv.slice(2);
if (!["container", "docker"].includes(engine))
  throw new Error("Use container or docker");
const failed: { profile: string; exitCode: number }[] = [];
const osArchive = command === "build" ? prepareBuild() : undefined;
for (const profile of PROFILES) {
  const image = ["build", "check", "scan"].includes(command)
    ? defaultImage(profile)
    : profile;
  if (osArchive) {
    console.log(`\nbuild: ${image}`);
    buildImage({ engine, profile }, osArchive);
    continue;
  }
  let runProfile: () => unknown;
  if (command === "audit" || command === "locks") {
    if (!Object.hasOwn(PROFILE_PACKAGES, profile)) continue;
    const args = [
      "--dir",
      join(CLI_DIR, "image", "tools", profile),
      ...(command === "audit"
        ? ["audit", "--audit-level=moderate"]
        : [
            "install",
            "--lockfile-only",
            "--frozen-lockfile",
            "--ignore-scripts",
          ]),
    ];
    runProfile = () => execFileSync("pnpm", args, { stdio: "inherit" });
  } else if (command === "scan") {
    runProfile = () => scanImage(engine, image);
  } else if (command === "check") {
    runProfile = () =>
      execFileSync(
        engine,
        [
          "run",
          "--rm",
          ...(engine === "docker" ? ["--pull=never"] : []),
          image,
          "node",
          "/opt/agent-sandbox/check.ts",
        ],
        { stdio: "inherit" },
      );
  } else throw new Error("Use build|check|scan|audit|locks [container|docker]");
  console.log(`\n${command}: ${image}`);
  try {
    runProfile();
  } catch (error) {
    const failure = error as Error;
    if (command === "scan") console.error(failure.message);
    failed.push({
      profile,
      exitCode: failureExitCode(failure),
    });
  }
}

if (failed.length) {
  console.error(
    `${command} failed for: ${failed.map(({ profile, exitCode }) => `${profile} (exit ${exitCode})`).join(", ")}`,
  );
  process.exitCode = (
    failed.find(({ exitCode }) => exitCode !== POLICY_EXIT_CODE) ?? failed[0]
  ).exitCode;
}
