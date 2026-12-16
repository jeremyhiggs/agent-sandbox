import { defaultImage, hasLocalImage } from "../packages/cli/src/build-os.ts";
import { ROOT } from "../packages/cli/src/paths.ts";
import {
  ensureRootlessPodman,
  hasPodmanImage,
  localEngine,
} from "../packages/cli/src/runtime.ts";
import {
  ensureContainerService,
  listGuests,
} from "../packages/cli/src/sandbox.ts";
import { executable } from "./process.ts";

export function developmentArgs(args: string[]): string[] {
  return args[0] === "run"
    ? ["run", `--development-root=${ROOT}`, ...args.slice(1)]
    : args;
}

export function requireSmokeHost(): void {
  if (localEngine() === "container" && process.arch !== "arm64")
    throw new Error("This smoke test requires an Apple silicon Mac.");
  executable("git");
}

export function requireSmokeImage(profile = "base"): void {
  if (localEngine() === "podman") {
    ensureRootlessPodman();
    if (!hasPodmanImage(defaultImage(profile)))
      throw new Error("Build the current " + profile + " image first.");
    return;
  }
  let container: string;
  try {
    container = executable("container");
  } catch (cause) {
    throw new Error("Apple Container is required. Run `mise install`.", {
      cause,
    });
  }
  ensureContainerService(container);
  if (!hasLocalImage(container, defaultImage(profile)))
    throw new Error(
      `The current default ${profile} image is missing. Run \`mise run build\`.`,
    );
}

export function smokeGuest(name: string) {
  return [...listGuests()].find((guest) => guest.name === name);
}
