import { execFileSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  readdirSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { ROOT } from "../packages/cli/src/paths.ts";
import { DEV_FIXTURE_LABEL } from "../packages/cli/src/sandbox.ts";
import { executable } from "./process.ts";

export type Guest = {
  configuration: {
    id: string;
    labels?: Record<string, string>;
    image?: { reference?: string };
  };
  status: { state: string };
};
export type CacheRecord = {
  id: string;
  description: string;
  inUse: boolean;
  shared: boolean;
};
const projectDescription =
  /\/opt\/agent-sandbox\/|packages\/cli\/image\/tools\/(?:base|codex|claude|opencode)\//;
const osArchive = /^os-(?:arm64|amd64)-[a-f0-9]{64}\.tar\.gz$/;
const buildArtifact =
  /^(?:apko|package-cache|release|swift-module-cache|vale|os-(?:arm64|amd64)-[a-f0-9]{64}\.tar\.gz)$/;
const versionedImage =
  /^agent-sandbox:(?:base|codex|claude|opencode|agy)-v\d+\.\d+\.\d+-(?:arm64|x64)-[a-f0-9]{64}$/;

export function ownedGuests(guests: Guest[], root: string): Guest[] {
  return guests.filter(
    ({ configuration }) =>
      configuration.labels?.["dev.agent-container.managed"] === "true" &&
      configuration.labels[DEV_FIXTURE_LABEL] === root,
  );
}
export function cacheIds(
  records: CacheRecord[],
  archives: string[] = [],
): string[] {
  return records
    .filter(
      (record) =>
        record.inUse === false &&
        record.shared === false &&
        (projectDescription.test(record.description) ||
          archives.some((archive) =>
            record.description.includes(`ADD .artifacts/${archive} /`),
          )) &&
        typeof record.id === "string" &&
        /^[a-z0-9]+$/.test(record.id),
    )
    .map((record) => record.id);
}
export function generatedArtifacts(names: string[]): string[] {
  return names.filter((name) => buildArtifact.test(name));
}

function main() {
  const { values } = parseArgs({
    options: {
      "dry-run": { type: "boolean" },
      image: { type: "string", multiple: true },
      help: { type: "boolean", short: "h" },
    },
  });
  if (values.help) {
    console.log(
      "Usage: mise run cleanup -- [--dry-run] [--image AGENT_SANDBOX_TAG]...",
    );
    return;
  }
  const images = values.image ?? [];
  for (const image of images)
    if (!versionedImage.test(image))
      throw new Error(`Not a versioned Agent Sandbox image: ${image}`);
  const root = realpathSync(ROOT);
  const run = (command: string, args: string[]) =>
    execFileSync(command, args, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 120_000,
      maxBuffer: 16 * 1024 * 1024,
    });
  const change = (description: string, action: () => unknown) => {
    console.log(
      `${values["dry-run"] ? "Would remove" : "Removing"}: ${description}`,
    );
    if (!values["dry-run"]) action();
  };
  const section = (name: string, action: () => void) => {
    try {
      action();
    } catch (error) {
      console.error(
        `${name}: ${error instanceof Error ? error.message : String(error)}`,
      );
      process.exitCode = 1;
    }
  };
  const available = (name: string) => {
    try {
      return executable(name);
    } catch {
      console.log(`${name}: not installed; skip`);
      return undefined;
    }
  };
  let archives: string[] = [];
  const cached = (
    label: string,
    records: CacheRecord[],
    prune: (ids: string) => void,
  ) => {
    const ids = [...new Set(cacheIds(records, archives))];
    if (!ids.length) {
      console.log(`${label}: no project cache records`);
      return;
    }
    change(`${label}: ${ids.length} unused project cache records`, () =>
      prune(`^(${ids.join("|")})$`),
    );
  };
  section("Checkout build artifacts", () => {
    const artifacts = join(root, ".artifacts");
    if (!existsSync(artifacts)) return;
    if (lstatSync(artifacts).isSymbolicLink())
      throw new Error("Refusing to follow a symlinked .artifacts directory");
    const names = generatedArtifacts(readdirSync(artifacts));
    archives = names.filter((name) => osArchive.test(name));
    for (const name of names) {
      change(`.artifacts/${name}`, () =>
        rmSync(join(artifacts, name), { recursive: true, force: true }),
      );
    }
  });
  const container = available("container");
  if (container)
    section("Apple Container", () => {
      const guests: Guest[] = JSON.parse(
        run(container, ["ls", "--all", "--format", "json"]),
      );
      const disposable = ownedGuests(guests, root);
      if (!disposable.length)
        console.log("Apple Container: no owned development sandboxes");
      for (const guest of disposable)
        change(`sandbox ${guest.configuration.id}`, () =>
          run(container, ["delete", "--force", guest.configuration.id]),
        );
      for (const image of images) {
        if (
          guests.some(
            (guest) =>
              !disposable.includes(guest) &&
              [image, `docker.io/library/${image}`].includes(
                guest.configuration.image?.reference ?? "",
              ),
          )
        ) {
          console.log(`Preserving image in use: ${image}`);
          continue;
        }
        try {
          run(container, ["image", "inspect", image]);
        } catch (error) {
          if (
            String((error as { stderr?: unknown }).stderr).includes(
              "image not found:",
            )
          )
            continue;
          throw error;
        }
        change(`Apple Container image ${image}`, () =>
          run(container, ["image", "rm", image]),
        );
      }
      const builder = guests.find(
        (guest) =>
          guest.configuration.id === "buildkit" &&
          guest.configuration.labels?.["com.apple.container.resource.role"] ===
            "builder" &&
          guest.status.state === "running",
      );
      if (!builder) {
        console.log("Apple BuildKit: not running; skip");
        return;
      }
      const buildctl = (args: string[]) =>
        run(container, ["exec", builder.configuration.id, "buildctl", ...args]);
      const records: CacheRecord[] = JSON.parse(
        buildctl(["du", "--format", "{{json .}}"]),
      );
      cached("Apple BuildKit", records, (ids) => {
        console.log(buildctl(["prune", "--filter", `id~=${ids}`]).trim());
        console.log(
          run(container, [
            "exec",
            builder.configuration.id,
            "fstrim",
            "-v",
            "/",
          ]).trim(),
        );
      });
    });
  const docker = available("docker");
  if (docker)
    section("Docker Desktop", () => {
      for (const image of images) {
        const tags = run(docker, [
          "image",
          "ls",
          "--filter",
          `reference=${image}`,
          "--format",
          "{{.Repository}}:{{.Tag}}",
        ])
          .trim()
          .split("\n");
        if (
          tags.includes(image) &&
          run(docker, [
            "ps",
            "-a",
            "--filter",
            `ancestor=${image}`,
            "--format",
            "{{.ID}}",
          ]).trim()
        ) {
          console.log(`Preserving image in use: ${image}`);
          continue;
        }
        if (tags.includes(image))
          change(`Docker image ${image}`, () =>
            run(docker, ["image", "rm", image]),
          );
      }
      const buildx = (command: string, args: string[]) =>
        run(docker, ["buildx", command, "--builder", "desktop-linux", ...args]);
      const raw = buildx("du", ["--format", "{{json .}}"]);
      const records: CacheRecord[] = raw
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((line) => {
          const record = JSON.parse(line);
          return {
            id: record.ID,
            description: record.Description,
            inUse: record.Reclaimable !== true,
            shared: record.Shared !== false,
          };
        });
      cached("Docker BuildKit", records, (ids) => {
        console.log(
          buildx("prune", ["--filter", `id=${ids}`, "--force"]).trim(),
        );
      });
    });
}

if (import.meta.main) main();
