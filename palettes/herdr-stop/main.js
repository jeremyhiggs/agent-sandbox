import SandboxLauncher from "./launcher.js";

export default class SandboxStop extends SandboxLauncher {
  get operation() {
    return { state: "running", title: "Stop Agent Sandbox" };
  }
}
