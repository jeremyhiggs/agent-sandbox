import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";

// The native app supplies these modules. Exercise the launcher methods with
// their actual command/request boundary in a Node process, not a live app.
const events: unknown[][] = [];
let folder: string | undefined = "/work";
let fail = false;
const fixture = {
  closeOverlay: (id: string) => events.push(["close", id]),
  run: (command: string) => events.push(["run", command]),
  pickFolder: async () => folder,
  exec: async (program: string, args: string[]) => {
    events.push([program, ...args]);
    if (fail) throw new Error("Search failed");
    return {
      code: 0,
      stderr: "",
      stdout: JSON.stringify({
        ok: true,
        data: {
          root: args.includes("--project-root=/work") ? "/work" : "/home",
          checkouts: [],
        },
      }),
    };
  },
};
const state = globalThis as typeof globalThis & {
  agentSandboxHerdrFixture: typeof fixture;
};
state.agentSandboxHerdrFixture = fixture;
const mocks: Record<string, string> = {
  "gpui-base":
    "export let Button, Checkbox, h_flex, Input, InputState, v_flex;",
  "gpui-kit": "export let div; export class View {}",
  herdr: `const fixture = globalThis.agentSandboxHerdrFixture;
export const { closeOverlay, run, pickFolder, exec } = fixture;
export const props = () => ({overlay: 'fixture-overlay'});
export let checking, focused, notify, spaces, theme;`,
};
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (Object.hasOwn(mocks, specifier))
      return {
        url: `data:text/javascript,${encodeURIComponent(mocks[specifier])}`,
        shortCircuit: true,
      };
    return nextResolve(specifier, context);
  },
});
const { default: Launcher } = await import(
  new URL("main.js", import.meta.url).href
);
hooks.deregister();

// Each invocation supplies the launcher with an isolated UI context whose
// asynchronous job can be awaited directly.
type Context = {
  spawn(callback: (context: Context) => Promise<void>): void;
  notify(): void;
};
let job = Promise.resolve();
const cx: Context = {
  spawn: (callback) => {
    job = callback(cx);
  },
  notify: () => {},
};

test("Back from the Herdr launcher closes its own overlay before reopening the palette", () => {
  events.length = 0;
  new Launcher().backToPalette();
  assert.deepEqual(events, [
    ["close", "fixture-overlay"],
    ["run", "app.palette"],
  ]);
});

test("Herdr project refresh preserves the search scope and filter", async () => {
  events.length = 0;
  let filter = "";
  const launcher = new Launcher();
  Object.assign(launcher, {
    projectRoot: null,
    checkoutFilter: {
      set_value: (value: string) => {
        filter = value;
      },
    },
  });
  launcher.loadCheckouts(cx);
  await job;
  filter = "selected filter";
  launcher.loadCheckouts(cx, { refresh: true });
  await job;
  assert.equal(filter, "selected filter");
  launcher.loadCheckouts(cx, { changeRoot: true });
  await job;
  assert.deepEqual(launcher.checkoutPicker, { root: "/work", checkouts: [] });
  launcher.loadCheckouts(cx, { refresh: true });
  await job;
  // A cancelled or failed folder change must retain previous results and scope.
  folder = undefined;
  launcher.loadCheckouts(cx, { changeRoot: true });
  await job;
  folder = "/missing";
  fail = true;
  launcher.loadCheckouts(cx, { changeRoot: true });
  await job;
  assert.equal(launcher.error, "Search failed");
  fail = false;
  launcher.loadCheckouts(cx, { refresh: true });
  await job;
  assert.deepEqual(launcher.checkoutPicker, { root: "/work", checkouts: [] });
  assert.deepEqual(events, [
    ["agent-sandbox", "palette-checkouts", "--json"],
    ["agent-sandbox", "palette-checkouts", "--refresh", "--json"],
    ["agent-sandbox", "palette-checkouts", "--project-root=/work", "--json"],
    [
      "agent-sandbox",
      "palette-checkouts",
      "--project-root=/work",
      "--refresh",
      "--json",
    ],
    ["agent-sandbox", "palette-checkouts", "--project-root=/missing", "--json"],
    [
      "agent-sandbox",
      "palette-checkouts",
      "--project-root=/work",
      "--refresh",
      "--json",
    ],
  ]);
});
