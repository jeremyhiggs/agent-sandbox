import { run } from "../../../scripts/process.ts";

type LocalEngine = "podman" | "container";
type Engine = LocalEngine | "docker";

export function localEngine(): LocalEngine {
  if (process.platform === "linux") return "podman";
  if (process.platform === "darwin") return "container";
  throw new Error("Agent Sandbox requires Linux or macOS");
}

export function selectEngine(requested?: string, docker = false): Engine {
  const native = localEngine();
  if (requested === undefined || requested === native) return native;
  if (requested === "docker" && docker) return requested;
  throw new Error(
    "Use local rootless Podman on Linux or Apple Container on macOS",
  );
}

export function engineArgs(engine: string, args: string[]): string[] {
  return engine === "podman" ? ["--remote=false", ...args] : args;
}

export function runEngine(engine: string, args: string[]): string {
  return run(engine, engineArgs(engine, args));
}

export function ensureRootlessPodman(): void {
  if (process.platform !== "linux" || process.getuid?.() === 0)
    throw new Error("Local Podman requires a non-root user on Linux");
  if (
    runEngine("podman", [
      "info",
      "--format",
      "{{.Host.Security.Rootless}}",
    ]).trim() !== "true"
  )
    throw new Error("Agent Sandbox requires local rootless Podman");
}

export function hasPodmanImage(image: string): boolean {
  try {
    runEngine("podman", ["image", "exists", "--", image]);
    return true;
  } catch (error) {
    if ((error as { status?: number }).status === 1) return false;
    throw error;
  }
}
