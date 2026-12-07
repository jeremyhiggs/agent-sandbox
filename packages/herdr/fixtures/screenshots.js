import {
  appHome,
  checking,
  nextCommand,
  readTextFile,
  writeTextFile,
} from "herdr";

export default function withScreenshotCommands(Launcher) {
  return class ScreenshotLauncher extends Launcher {
    init(properties, cx) {
      super.init(properties, cx);
      if (checking()) return;
      cx.spawn(async (cx) => {
        const data = `${appHome()}/data`;
        const name = await readTextFile(`${data}/screenshot-name`);
        for (;;) {
          const scene = await nextCommand();
          try {
            const deadline = Date.now() + 10_000;
            while (
              this.busy ||
              !(this.operation ? this.sandboxes : this.context)
            ) {
              if (this.error || Date.now() >= deadline)
                throw new Error(this.error || "Palette did not load");
              await new Promise((resolve) => cx.timer.after(100, resolve));
            }
            if (scene === "checkout") {
              if (!this.currentCheckout) throw new Error("No fixture checkout");
              this.name.set_value(name);
              cx.notify();
              await writeTextFile(`${data}/screenshot-ready-${scene}`, scene);
              continue;
            }
            if (scene === "antigravity" || scene === "claude-login") {
              if (!this.currentCheckout) throw new Error("No fixture checkout");
              this.program = scene === "antigravity" ? "agy" : "claude";
              this.name.set_value(
                scene === "antigravity" ? "antigravity-demo" : "claude-demo",
              );
              this.shareCheckout = this.currentCheckout;
              this.shareAuth = scene === "claude-login" ? "claude" : null;
              if (this.shareAuth)
                this.loginFile.set_value("/tmp/demo-login/claude-token");
              cx.notify();
              await writeTextFile(`${data}/screenshot-ready-${scene}`, scene);
              continue;
            }
            if (scene === "launch") {
              if (!this.currentCheckout) throw new Error("No fixture checkout");
              this.name.set_value(name);
              this.shareCheckout = this.currentCheckout;
              this.launch(cx);
              return;
            }
            const target = this.sandboxes?.find((item) => item.name === name);
            if (!target) throw new Error("Fixture sandbox missing");
            if (scene === "stop" && target.state === "running") {
              this.submit(
                ["stop", `--name=${target.name}`],
                `Stopped sandbox ${target.name}`,
                cx,
              );
            } else if (scene === "start" && target.state === "stopped") {
              this.submit(
                ["start", "--detach", `--name=${target.name}`],
                `Started sandbox ${target.name}`,
                cx,
              );
            } else {
              throw new Error(`Unexpected screenshot scene ${scene}`);
            }
            return;
          } catch (error) {
            await writeTextFile(`${data}/screenshot-error`, String(error));
            return;
          }
        }
      });
    }
  };
}
