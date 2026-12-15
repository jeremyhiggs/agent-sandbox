import { execFileSync } from "node:child_process";
import { executable, quote, run } from "../../scripts/process.ts";

import { engineArgs, localEngine } from "../cli/src/runtime.ts";

export const HERDR_LABEL = "dev.agent-container.herdr";
export const CORE_LABEL = "dev.agent-container.hc-session";
export const CORE_SOCKET_LABEL = "dev.agent-container.hc-socket";
export const VIA_LABEL = "dev.agent-container.hc-via";
export const SPACE_LABEL = "dev.agent-container.herdr-space";
export const TAB_LABEL = "dev.agent-container.herdr-tab";

type Labels = Record<string, string>;
type Machine = { name: string; via?: boolean; target?: string };

export function hostHC(labels: Labels, args: string[]): string {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HC_SESSION: labels[CORE_LABEL] || "default",
  };
  // Do not let an inherited socket override the chosen core.
  delete env.HC_SOCKET;
  if (labels[CORE_SOCKET_LABEL]) env.HC_SOCKET = labels[CORE_SOCKET_LABEL];
  return execFileSync("hc", args, {
    encoding: "utf8",
    stdio: ["inherit", "pipe", "inherit"],
    env,
  });
}

export function registerSandbox(name: string, labels: Labels): void {
  if (labels[HERDR_LABEL] !== "true") return;
  executable("hc");
  const existing = findMachine(name, labels);
  const via = labels[VIA_LABEL] || hcTransport(name);
  if (existing) {
    if (sameTransport(existing, via)) return;
    throw new Error(
      `hc machine name already exists with another transport: ${name}`,
    );
  }
  hostHC(labels, ["machine", "add", "--name", name, "--via", via]);
}

export function unregisterSandbox(name: string, labels: Labels): void {
  const existing = findMachine(name, labels);
  if (!existing) return;
  const via = labels[VIA_LABEL] || hcTransport(name);
  if (!sameTransport(existing, via))
    throw new Error(`Refusing to remove a different hc transport: ${name}`);
  hostHC(labels, ["machine", "rm", name]);
}

function findMachine(name: string, labels: Labels): Machine | undefined {
  const { machines } = JSON.parse(
    hostHC(labels, ["machine", "ls", "--json"]),
  ) as { machines: Machine[] };
  return machines.find((machine) => machine.name === name);
}

export function hcTransport(
  name: string,
  container = executable(localEngine()),
): string {
  return [
    container,
    ...engineArgs(localEngine(), ["exec", "-i", name, "sh", "-c"]),
  ]
    .map(quote)
    .join(" ");
}

function sameTransport(machine: Machine, via: string): boolean {
  return machine.via === true && machine.target === via;
}

export function appTarget(
  name: string,
  options: { "herdr-space"?: string; "herdr-tab"?: string },
): { space: string; tab: string } {
  const prefix = name + "/";
  if (!options["herdr-space"]?.startsWith(prefix))
    throw new Error(
      `Herdr spaces are scoped to a machine; choose a space belonging to ${name}. Use --hc-session at creation to choose the host core.`,
    );
  const spaces = JSON.parse(run("herdr-app", ["ls"])).spaces;
  const space = spaces.find(
    (space: { id: string }) => space.id === options["herdr-space"],
  );
  if (!space)
    throw new Error(`Herdr space not found: ${options["herdr-space"]}`);
  const tab = options["herdr-tab"];
  if (
    tab &&
    (!tab.startsWith(prefix) ||
      !space.tabs.some((item: { id: string }) => item.id === tab))
  )
    throw new Error(`Herdr tab is not in that space: ${tab}`);
  // The app prefixes guest labels with the registered machine name itself.
  return {
    space: space.id.slice(prefix.length),
    tab: tab?.slice(prefix.length) ?? "",
  };
}
