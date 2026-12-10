import { execFileSync } from "node:child_process";
import { lstatSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { ROOT } from "../packages/cli/src/paths.ts";
import {
  DEV_FIXTURE_LABEL,
  MANAGED_LABEL,
} from "../packages/cli/src/sandbox.ts";
import { executable } from "./process.ts";

export type Guest = {
  configuration: {
    id: string;
    labels?: Record<string, string>;
    image?: { reference?: string; descriptor?: { digest?: string } };
  };
  status: { state: string };
};
export type CacheRecord = {
  id: string;
  description?: string;
  inUse: boolean;
  shared: boolean;
};
export type AppleImage = {
  configuration: { name: string; descriptor: { digest: string } };
  variants?: { digest?: string }[];
};
const projectDescription =
  /\/opt\/agent-sandbox\/|packages\/cli\/image\/tools\/(?:base|codex|claude|opencode|agy)\//;
const osArchive = /^os-(?:arm64|amd64)-[a-f0-9]{64}\.tar\.gz$/;
const artifactDirs = new Set([
  "apko",
  "package-cache",
  "release",
  "swift-module-cache",
  "vale",
]);
const versionedImage =
  /^agent-sandbox:(?:base|codex|claude|opencode|agy)-v\d+\.\d+\.\d+-(?:arm64|x64)-[a-f0-9]{64}$/;

export function ownedGuests(guests: Guest[], root: string): Guest[] {
  return guests.filter(
    ({ configuration }) =>
      configuration.labels?.[MANAGED_LABEL] === "true" &&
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
        typeof record.description === "string" &&
        (projectDescription.test(record.description) ||
          archives.some((archive) =>
            record.description?.includes(`ADD .artifacts/${archive} /`),
          )) &&
        typeof record.id === "string" &&
        /^[a-z0-9]+$/.test(record.id),
    )
    .map((record) => record.id);
}
export function appleCacheRecords(raw: string): CacheRecord[] {
  const records = JSON.parse(raw);
  if (records === null) return [];
  if (!Array.isArray(records))
    throw new Error("Invalid Apple BuildKit cache inventory");
  return records;
}
export function dockerCacheRecords(raw: string): CacheRecord[] {
  return raw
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
}
export function generatedArtifacts(names: string[]): string[] {
  return names.filter((name) => artifactDirs.has(name) || osArchive.test(name));
}
function imageName(reference: string): string {
  return reference
    .replace(/^docker\.io\//, "")
    .replace(/^library\//, "")
    .split("@")[0];
}
export function appleImageInUse(guests: Guest[], image: AppleImage): boolean {
  const digests = new Set([
    image.configuration.descriptor.digest,
    ...(image.variants ?? []).map((variant) => variant.digest).filter(Boolean),
  ]);
  return guests.some(({ configuration }) => {
    const reference = configuration.image?.reference;
    const digest = configuration.image?.descriptor?.digest;
    return (
      !reference ||
      !digest ||
      imageName(reference) === imageName(image.configuration.name) ||
      digests.has(digest)
    );
  });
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
  const images = [...new Set(values.image ?? [])];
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
  const section = (name: string, action: () => void): boolean => {
    try {
      action();
      return true;
    } catch (error) {
      console.error(
        `${name}: ${error instanceof Error ? error.message : String(error)}`,
      );
      process.exitCode = 1;
      return false;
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
  const artifacts = join(root, ".artifacts");
  let names: string[] = [];
  section("Checkout build artifacts", () => {
    const info = lstatSync(artifacts, { throwIfNoEntry: false });
    if (!info) return;
    if (!info.isDirectory())
      throw new Error("Refusing to follow a non-directory .artifacts path");
    names = generatedArtifacts(readdirSync(artifacts));
  });
  const archives = names.filter((name) => osArchive.test(name));
  let cacheComplete = true;
  const cached = (
    label: string,
    records: CacheRecord[],
    prune: (ids: string) => void,
  ) => {
    const ids = [...new Set(cacheIds(records, archives))];
    if (!ids.length) {
      console.log(`${label}: no project cache records`);
      return false;
    }
    if (values["dry-run"])
      for (const record of records)
        if (ids.includes(record.id))
          console.log(`  ${record.id}: ${record.description}`);
    change(`${label}: ${ids.length} unused project cache records`, () => {
      for (let offset = 0; offset < ids.length; offset += 200)
        prune(`^(${ids.slice(offset, offset + 200).join("|")})$`);
    });
    return true;
  };
  const foundImages = new Set<string>();
  const container = available("container");
  if (container) {
    const appleAvailable = section("Apple Container inventory", () => {
      const listGuests = (): Guest[] =>
        JSON.parse(run(container, ["ls", "--all", "--format", "json"]));
      const guests = listGuests();
      const disposable = ownedGuests(guests, root);
      if (!disposable.length)
        console.log("Apple Container: no owned development sandboxes");
      for (const guest of disposable)
        section(`Sandbox ${guest.configuration.id}`, () =>
          change(
            `sandbox ${guest.configuration.id} (${guest.status.state})`,
            () => run(container, ["delete", "--force", guest.configuration.id]),
          ),
        );
      if (images.length)
        section("Apple Container image inventory", () => {
          const catalog: AppleImage[] = JSON.parse(
            run(container, ["image", "ls", "--format", "json"]),
          );
          const remaining = values["dry-run"]
            ? guests.filter((guest) => !disposable.includes(guest))
            : listGuests();
          for (const tag of images)
            section(`Apple Container image ${tag}`, () => {
              const image = catalog.find(
                (entry) => imageName(entry.configuration.name) === tag,
              );
              if (!image) return;
              foundImages.add(tag);
              if (appleImageInUse(remaining, image)) {
                console.log(`Apple Container: preserving image in use: ${tag}`);
                return;
              }
              change(`Apple Container image ${tag}`, () =>
                run(container, ["image", "rm", tag]),
              );
            });
        });
      const builder = guests.find(
        (guest) =>
          guest.configuration.id === "buildkit" &&
          guest.configuration.labels?.["com.apple.container.resource.role"] ===
            "builder" &&
          guest.status.state === "running",
      );
      if (!builder) {
        console.log("Apple BuildKit: not running; skip");
        cacheComplete = false;
        return;
      }
      const buildctl = (args: string[]) =>
        run(container, ["exec", builder.configuration.id, "buildctl", ...args]);
      let pruned = false;
      if (
        !section("Apple BuildKit", () => {
          const records = appleCacheRecords(
            buildctl(["du", "--format", "{{json .}}"]),
          );
          pruned = cached("Apple BuildKit", records, (ids) => {
            console.log(buildctl(["prune", "--filter", `id~=${ids}`]).trim());
          });
        })
      )
        cacheComplete = false;
      if (pruned)
        section("Apple builder disk trim", () => {
          if (values["dry-run"])
            console.log("Would trim free blocks on the Apple builder disk");
          else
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
    if (!appleAvailable) cacheComplete = false;
  }
  const docker = available("docker");
  if (docker) {
    for (const image of images)
      section(`Docker image ${image}`, () => {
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
        if (!tags.includes(image)) return;
        foundImages.add(image);
        if (
          run(docker, [
            "ps",
            "-a",
            "--filter",
            `ancestor=${image}`,
            "--format",
            "{{.ID}}",
          ]).trim()
        ) {
          console.log(`Docker: preserving image in use: ${image}`);
          return;
        }
        change(`Docker image ${image}`, () =>
          run(docker, ["image", "rm", image]),
        );
      });
    if (
      !section("Docker Desktop BuildKit", () => {
        const buildx = (command: string, args: string[]) =>
          run(docker, [
            "buildx",
            command,
            "--builder",
            "desktop-linux",
            ...args,
          ]);
        const records = dockerCacheRecords(
          buildx("du", ["--format", "{{json .}}"]),
        );
        cached("Docker BuildKit", records, (ids) => {
          console.log(
            buildx("prune", ["--filter", `id=${ids}`, "--force"]).trim(),
          );
        });
      })
    )
      cacheComplete = false;
  }
  for (const image of images)
    if (!foundImages.has(image))
      console.log(`Image not found in the available inventories: ${image}`);
  for (const name of names)
    section(`Artifact ${name}`, () => {
      if (!cacheComplete && osArchive.test(name)) {
        console.log(`Keeping archive for cache cleanup retry: ${name}`);
        return;
      }
      change(`.artifacts/${name}`, () =>
        rmSync(join(artifacts, name), { recursive: true, force: true }),
      );
    });
}

if (import.meta.main) main();
