---
name: rex-block-capture
description: Record and verify live Rex block demos during development. Use for screenshots, screen recordings, and desktop or mobile viewport checks.
---

# Capture Rex Blocks

Use a temporary session with sample files. Record the live Rex client when
the demo needs to show the native interface. You can also render live block
output with `rex capture -s SESSION -b BLOCK --format html` and record that
view. Name the capture source when sharing the result.

## Agent Sandbox demos

Follow the [capture tasks](../../docs/verification.md#capture-the-rex-block).
Use the base image and Rex Server 1.1 (preview 4 or later).

| Capture source                  | Command                                  | Output             |
| ------------------------------- | ---------------------------------------- | ------------------ |
| Browser on Linux                | `scripts/podman-security.sh rex-capture` | Desktop and mobile |
| Browser on Apple silicon        | `mise run capture:rex`                   | Desktop and mobile |
| Native Rex.app on Apple silicon | `mise run capture:rex:native`            | One Mac window     |

Keep the native task separate. Use an unlocked display and the signed
Peekaboo Bridge with existing permissions. Check the app PID on the private
server and the window ID before recording. Stop if a permission is missing.

## Recording workflow

Use a disposable Rex server with its own configuration, state and Unix socket.
Run the [Shell workflow](../../packages/rex/control-smoke.ts) at 430 × 932
and 1280 × 800. Resize both the terminal and overlay to the measured grid.
Send real keys to launch without a checkout. Check guest-only login and
confirm that nested containers are off. Show stop confirmation, restart and
focus returning to the original terminal. Include mount inspection on Linux.

Check the PNG dimensions and decode the silent MP4. Review text, transitions
and host data before sharing. Keep captures under `.artifacts/`. Remove the
test guest and sessions on the disposable server and verify cleanup.
Leave the user's other sessions open.

## Browser setup

Run `mise install`. The capture tasks use the Node.js and FFmpeg pins in
`mise.toml` through PATH. Use FFmpeg with libx264 and ffprobe.
The recorder needs no npm packages.

Install Chromium on the host. The recorder searches PATH for `chromium` and
`chromium-browser` before it tries `google-chrome`, `google-chrome-stable`
and `chrome`. To select a browser, set `REX_CAPTURE_CHROMIUM`. The older
`REX_CAPTURE_CHROME` setting still works. An invalid override stops the capture.
On macOS, the recorder follows symlinks to the executable inside the app bundle.
If the browser times out during viewport setup, check that path first.

## Reuse the recorder

Keep this file and [the recorder](scripts/record-rex-viewport.mjs) together
under `skills/rex-block-capture/`. Keep the sample data and Rex actions in
your project's capture scripts. Update the capture links and task names
when you copy the skill.

Import `findBrowser` and `recordViewport` from the recorder. Call `findBrowser()`
before starting Rex so a missing browser fails early. Use the returned path
for screenshots and pass it as the `chrome` option to `recordViewport`.
The recorder runs `ffmpeg` from PATH unless you set `REX_CAPTURE_FFMPEG`.

Pass an MP4 path as `video` and set `width` and `height` for the target size.
The default is 430 × 932. Set `mobile: false` for a desktop viewport. You can
set `sessionTitle` and `blockTitle` for the demo. The callback receives the
viewport size, terminal and block dimensions, and two functions.
Call `render(html, overlay)` with live HTML from Rex.
Set `overlay` to true for the block in front. Call `captureStill(file)` to
save a PNG. Drive the Rex actions from the callback while the recorder runs.
