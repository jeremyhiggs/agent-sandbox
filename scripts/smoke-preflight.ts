import { defaultImage, hasLocalImage } from "../packages/cli/src/build-os.ts";
import { ensureContainerService } from "../packages/cli/src/sandbox.ts";
import { executable } from "./process.ts";

export function requireSmokeHost(): void {
  if (process.platform !== "darwin" || process.arch !== "arm64")
    throw new Error("This smoke test requires an Apple silicon Mac.");
  executable("git");
}

export function requireSmokeImage(profile = "base"): void {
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
