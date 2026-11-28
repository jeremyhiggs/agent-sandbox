import SandboxLauncher from "./launcher.js";

export default class SandboxStart extends SandboxLauncher {
  get operation() {
    return { state: "stopped", title: "Start Agent Sandbox" };
  }
}
