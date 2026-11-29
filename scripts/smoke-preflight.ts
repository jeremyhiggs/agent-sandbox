import { execFileSync } from "node:child_process";
import { ensureContainerService } from "../packages/cli/src/sandbox.ts";
import { executable } from "./process.ts";

export function requireSmokeHost(): void {
  if (process.platform !== "darwin" || process.arch !== "arm64")
    throw new Error("This smoke test requires an Apple silicon Mac.");
  executable("git");
}

export function requireSmokeImage(): void {
  let container: string;
  try {
    container = executable("container");
  } catch (cause) {
    throw new Error(
      "Apple Container is required. Run `mise install --locked`.",
      {
        cause,
      },
    );
  }
  ensureContainerService(container);
  try {
    execFileSync(container, ["image", "inspect", "agent-sandbox:base"], {
      encoding: "utf8",
      stdio: ["ignore", "ignore", "pipe"],
    });
  } catch (cause) {
    const { stderr } = cause as { stderr?: string };
    if (!stderr?.includes("image not found:")) throw cause;
    throw new Error(
      "The local agent-sandbox:base image is missing. Run `mise run build`.",
    );
  }
}
