import { Button, Checkbox, h_flex, Input, InputState, v_flex } from "gpui-base";
import { div, View } from "gpui-kit";
import {
  checking,
  closeOverlay,
  exec,
  focused,
  notify,
  pickFolder,
  props,
  run,
  spaces,
  theme,
} from "herdr";

async function request(args, timeout) {
  const result = await exec("agent-sandbox", [...args, "--json"], { timeout });
  let reply;
  try {
    reply = JSON.parse(result.stdout);
  } catch {
    throw new Error(
      result.stderr.trim() || "Agent Sandbox returned an invalid response.",
    );
  }
  if (result.code !== 0 || !reply.ok)
    throw new Error(
      reply.error?.message || "Agent Sandbox could not complete the request.",
    );
  return reply.data;
}

export default class SandboxLauncher extends View {
  get operation() {
    return null;
  }

  init(_props, cx) {
    this.context = null;
    this.error = "";
    this.busy = false;
    this.managing = Boolean(this.operation);
    this.sandboxes = null;
    this.stopTarget = null;
    if (checking()) return;
    if (this.operation) {
      this.manage(cx);
      return;
    }
    this.name = InputState.new({ placeholder: "Sandbox name" });
    this.prompt = InputState.new({ placeholder: "Initial prompt (optional)" });
    this.loginFile = InputState.new({
      placeholder: "Absolute path to private login file",
    });
    this.checkoutFilter = InputState.new({ placeholder: "Filter checkouts" });
    this.checkoutFilter.on("change", (_event, cx) => cx.notify());
    this.checkoutPicker = null;
    this.projectRoot = null;
    this.program = "shell";
    this.shareCheckout = null;
    this.shareAuth = null;

    const source = focused();
    const space = spaces().find((item) => item.active);
    const args = ["palette-context"];
    if (space?.machine === null) {
      const folder = (source?.space === space.id && source.cwd) || space.folder;
      if (folder) args.push(`--mount-git=${folder}`);
    }
    cx.spawn(async (cx) => {
      try {
        this.context = await request(args, 10_000);
        this.currentCheckout = this.context.checkout;
        this.name.set_value(this.context.name);
      } catch (error) {
        this.error = error.message;
      }
      cx.notify();
    });
  }

  loadCheckouts(cx, { changeRoot = false, refresh = false } = {}) {
    this.checkoutPicker ??= { root: null, checkouts: [] };
    this.busy = true;
    this.error = "";
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const args = ["palette-checkouts"];
        let projectRoot = this.projectRoot;
        if (changeRoot) {
          const root = await pickFolder({ prompt: "Search This Folder" });
          if (!root) return;
          projectRoot = root;
        }
        if (projectRoot) args.push(`--project-root=${projectRoot}`);
        if (refresh) args.push("--refresh");
        this.checkoutPicker = await request(args, 30_000);
        this.projectRoot = projectRoot;
        if (!refresh) this.checkoutFilter.set_value("");
      } catch (error) {
        this.error = error.message;
      } finally {
        this.busy = false;
        cx.notify();
      }
    });
  }

  chooseCheckout(cx, checkout) {
    this.busy = true;
    this.error = "";
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const folder =
          checkout ?? (await pickFolder({ prompt: "Share Git Checkout" }));
        if (folder) {
          this.shareCheckout = null;
          const context = await request(
            ["palette-context", `--mount-git=${folder}`],
            10_000,
          );
          if (!context.checkout || (checkout && context.checkout !== checkout))
            throw new Error(`No Git checkout found at ${folder}`);
          if (this.name.value() === this.context.name)
            this.name.set_value(context.name);
          this.context = context;
          this.shareCheckout = context.checkout;
          this.checkoutPicker = null;
        }
      } catch (error) {
        this.error = error.message;
      } finally {
        this.busy = false;
        cx.notify();
      }
    });
  }

  manage(cx) {
    this.managing = true;
    this.sandboxes = null;
    this.error = "";
    this.busy = true;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const listing = await request(["palette-sandboxes", "--herdr"], 60_000);
        this.sandboxes = this.operation
          ? listing.sandboxes.filter(
              ({ state }) => state === this.operation.state,
            )
          : listing.sandboxes;
      } catch (error) {
        this.error = error.message;
      } finally {
        this.busy = false;
        cx.notify();
      }
    });
  }

  backToPalette() {
    closeOverlay(props().overlay);
    run("app.palette");
  }

  launch(cx) {
    if (!this.context || this.busy || this.shareCheckout === null) return;
    const name = this.name.value().trim() || this.context.name;
    const args = ["run", "--herdr", "--detach", `--name=${name}`];
    if (this.shareCheckout) args.push(`--mount-git=${this.shareCheckout}`);
    if (this.shareAuth === this.program) {
      args.push("--use-host-login");
      if (this.program === "claude" || this.program === "opencode")
        args.push(`--login-file=${this.loginFile.value().trim()}`);
    }
    if (this.program !== "shell") {
      args.push(`--agent=${this.program}`);
      const prompt = this.prompt.value();
      if (prompt.trim()) args.push(`--prompt=${prompt}`);
    }
    this.submit(args, `Created sandbox ${name}`, cx);
  }

  submit(args, title, cx) {
    this.busy = true;
    this.error = "";
    cx.notify();
    const overlay = props().overlay;
    cx.spawn(async (cx) => {
      try {
        const result = await request(args, 300_000);
        notify({
          title,
          level: "success",
          ...(result.address
            ? {
                action: {
                  name: "pane.focus",
                  args: { terminal: result.address },
                },
              }
            : {}),
        });
        closeOverlay(overlay);
      } catch (error) {
        this.error = error.message;
        this.busy = false;
        cx.notify();
      }
    });
  }

  render() {
    const colors = theme();
    const label = (title) =>
      div().text_size(12).text_color(colors.muted).child(title);
    const button = (id, title, active = false) =>
      Button.new(id)
        .h(32)
        .px(12)
        .rounded(6)
        .border_1()
        .border_color(active ? colors.accent : colors.border)
        .bg(active ? colors.selected : colors.raised)
        .text_color(colors.foreground)
        .focus((style) => style.border_color(colors.accent))
        .child(title);
    const input = (state, title) =>
      Input.new(state)
        .h(34)
        .px(8)
        .border_1()
        .rounded(6)
        .border_color(colors.input)
        .bg(colors.background)
        .text_color(colors.foreground)
        .accessibility_label(title)
        .disabled(this.busy);
    const checkbox = (id, title, checked, change) =>
      Checkbox.new(id)
        .checked(checked)
        .disabled(this.busy)
        .accessibility_label(title)
        .on_click((_event, cx) => {
          change(!checked);
          cx.notify();
        })
        .child(
          h_flex()
            .gap(8)
            .child(
              div()
                .w(15)
                .child(checked ? "✓" : "□"),
            )
            .child(title),
        );
    const content = v_flex()
      .p(18)
      .gap(12)
      .text_color(colors.foreground)
      .child(
        div()
          .text_size(16)
          .font_semibold()
          .child(
            this.operation?.title ??
              (this.checkoutPicker
                ? "Share Git Checkout"
                : this.managing
                  ? "Manage Agent Sandboxes"
                  : "Launch Agent Sandbox"),
          ),
      );

    if (this.checkoutPicker) {
      const { root, checkouts } = this.checkoutPicker;
      const query = this.checkoutFilter.value().trim().toLowerCase();
      const matches = checkouts.filter(({ title }) =>
        title.toLowerCase().includes(query),
      );
      if (root)
        content.child(
          h_flex()
            .items_center()
            .gap(8)
            .child(
              div()
                .flex_1()
                .child(label(`Search folder: ${root}`)),
            )
            .child(
              button("refresh-projects", "Refresh projects")
                .disabled(this.busy)
                .on_click((_event, cx) =>
                  this.loadCheckouts(cx, { refresh: true }),
                ),
            ),
        );
      content.child(input(this.checkoutFilter, "Filter checkouts"));
      if (matches.length) {
        content.child(
          v_flex()
            .gap(6)
            .max_h(300)
            .overflow_y_scroll()
            .children(
              matches.map(({ path, title }) =>
                button(path, div().truncate().child(title))
                  .tooltip(path)
                  .disabled(this.busy)
                  .on_click((_event, cx) => this.chooseCheckout(cx, path)),
              ),
            ),
        );
      } else if (!this.error) {
        content.child(
          label(
            this.busy ? "Finding checkouts…" : "No matching Git checkouts.",
          ),
        );
      }
      if (this.error)
        content.child(
          div().text_size(12).text_color(colors.blocked).child(this.error),
        );
      return content.child(
        h_flex()
          .gap(8)
          .child(
            button("change-project-root", "Change search folder…")
              .disabled(this.busy)
              .on_click((_event, cx) =>
                this.loadCheckouts(cx, { changeRoot: true }),
              ),
          )
          .child(
            button("browse-checkout", "Choose checkout folder…")
              .disabled(this.busy)
              .on_click((_event, cx) => this.chooseCheckout(cx)),
          )
          .child(div().flex_1())
          .child(
            button("back", "Back")
              .disabled(this.busy)
              .on_click((_event, cx) => {
                this.checkoutPicker = null;
                this.error = "";
                cx.notify();
              }),
          ),
      );
    }

    if (this.managing) {
      if (this.stopTarget) {
        const name = this.stopTarget;
        content
          .child(div().child(`Stop ${name}?`))
          .child(
            label(
              "All guest processes end. Sandboxes created with --rm lose their guest files.",
            ),
          )
          .child(
            h_flex()
              .gap(8)
              .child(
                button("keep-running", "Back")
                  .disabled(this.busy)
                  .on_click((_event, cx) => {
                    this.stopTarget = null;
                    this.error = "";
                    cx.notify();
                  }),
              )
              .child(
                button("confirm-stop", "Stop", true)
                  .disabled(this.busy)
                  .on_click((_event, cx) =>
                    this.submit(
                      ["stop", `--name=${name}`],
                      `Stopped sandbox ${name}`,
                      cx,
                    ),
                  ),
              ),
          );
      } else if (this.sandboxes?.length) {
        content.child(
          v_flex()
            .gap(8)
            .max_h(320)
            .overflow_y_scroll()
            .children(
              this.sandboxes.map(({ name, state }) => {
                const row = h_flex()
                  .items_center()
                  .justify_between()
                  .gap(12)
                  .child(v_flex().child(div().child(name)).child(label(state)));
                if (state === "running")
                  row.child(
                    button(`stop-${name}`, "Stop")
                      .disabled(this.busy)
                      .on_click((_event, cx) => {
                        this.stopTarget = name;
                        this.error = "";
                        cx.notify();
                      }),
                  );
                if (state === "stopped")
                  row.child(
                    button(`start-${name}`, "Start")
                      .disabled(this.busy)
                      .on_click((_event, cx) =>
                        this.submit(
                          ["start", "--detach", `--name=${name}`],
                          `Started sandbox ${name}`,
                          cx,
                        ),
                      ),
                  );
                return row;
              }),
            ),
        );
      } else if (!this.error) {
        content.child(
          label(
            this.sandboxes
              ? this.operation
                ? `No ${this.operation.state} Herdr sandboxes.`
                : "No Herdr sandboxes."
              : "Loading sandboxes…",
          ),
        );
      }
      if (this.error)
        content.child(
          div().text_size(12).text_color(colors.blocked).child(this.error),
        );
      return content.child(
        h_flex()
          .justify_end()
          .gap(8)
          .when(!this.stopTarget, (footer) =>
            footer.child(
              button(
                "back",
                this.operation ? "Back to command palette" : "Back",
              )
                .disabled(this.busy)
                .on_click((_event, cx) => {
                  if (this.operation) {
                    this.backToPalette();
                    return;
                  }
                  this.managing = false;
                  this.stopTarget = null;
                  this.error = "";
                  cx.notify();
                }),
            ),
          )
          .child(
            button("close", "Close")
              .disabled(this.busy)
              .on_click(() => closeOverlay(props().overlay)),
          ),
      );
    }

    if (this.context) {
      content.child(label("Program")).child(
        h_flex()
          .gap(6)
          .children(
            this.context.programs.map(({ id, title }) =>
              button(id, title, id === this.program)
                .selected(id === this.program)
                .disabled(this.busy)
                .on_click((_event, cx) => {
                  if (this.program !== id) {
                    this.shareAuth = null;
                    this.loginFile.set_value("");
                  }
                  this.program = id;
                  cx.notify();
                }),
            ),
          ),
      );
      content
        .child(label("Sandbox name"))
        .child(input(this.name, "Sandbox name"));
      const choose = (choice, cx) => {
        this.shareCheckout = choice;
        this.error = "";
        cx.notify();
      };
      const current = this.currentCheckout;
      const choices = h_flex()
        .gap(6)
        .child(
          button(
            "checkout-none",
            "Without a checkout",
            this.shareCheckout === false,
          )
            .selected(this.shareCheckout === false)
            .disabled(this.busy)
            .on_click((_event, cx) => choose(false, cx)),
        );
      if (current)
        choices.child(
          button(
            "checkout-current",
            "Use current checkout",
            this.shareCheckout === current,
          )
            .selected(this.shareCheckout === current)
            .disabled(this.busy)
            .on_click((_event, cx) => this.chooseCheckout(cx, current)),
        );
      content.child(label("Share a Git checkout read/write?")).child(choices);
      if (this.shareCheckout && this.shareCheckout !== current)
        content.child(label(`Selected checkout: ${this.shareCheckout}`));
      else if (current) content.child(label(current));
      content.child(
        h_flex()
          .gap(6)
          .child(
            button("checkout-folder", "Choose checkout folder…")
              .disabled(this.busy)
              .on_click((_event, cx) => this.chooseCheckout(cx)),
          )
          .child(
            button("checkout-projects", "Load projects…")
              .disabled(this.busy)
              .on_click((_event, cx) => this.loadCheckouts(cx)),
          ),
      );
      if (this.program !== "shell") {
        content.child(
          checkbox(
            `${this.program}-auth`,
            "Use existing host login",
            this.shareAuth === this.program,
            (value) => {
              this.shareAuth = value ? this.program : null;
            },
          ),
        );
        if (
          this.shareAuth === this.program &&
          (this.program === "claude" || this.program === "opencode")
        ) {
          content
            .child(
              label(
                this.program === "claude"
                  ? "Private file containing a Claude setup token"
                  : "Private file exported with opencode auth export",
              ),
            )
            .child(
              input(this.loginFile, "Absolute path to private login file"),
            );
        }
        content
          .child(label("Initial prompt (optional)"))
          .child(input(this.prompt, "Initial prompt (optional)"));
      }
    } else if (!this.error) {
      content.child(label("Loading launch options…"));
    }

    if (this.error)
      content.child(
        div().text_size(12).text_color(colors.blocked).child(this.error),
      );
    return content.child(
      h_flex()
        .gap(8)
        .child(
          button("manage", "Manage sandboxes…")
            .disabled(this.busy)
            .on_click((_event, cx) => this.manage(cx)),
        )
        .child(div().flex_1())
        .child(
          button("back", "Back to command palette")
            .disabled(this.busy)
            .on_click(() => this.backToPalette()),
        )
        .child(
          button("cancel", "Cancel")
            .disabled(this.busy)
            .on_click(() => closeOverlay(props().overlay)),
        )
        .child(
          button("launch", this.busy ? "Launching…" : "Launch", true)
            .bg(colors.accent)
            .text_color(colors.accent_foreground)
            .disabled(this.busy || !this.context || this.shareCheckout === null)
            .on_click((_event, cx) => this.launch(cx)),
        ),
    );
  }
}
