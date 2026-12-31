import { spawn } from "node:child_process";
import { addAbortListener, once } from "node:events";
import { accessSync, constants, realpathSync, statSync } from "node:fs";
import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, delimiter, dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

export function findBrowser() {
  const override =
    process.env.REX_CAPTURE_CHROMIUM || process.env.REX_CAPTURE_CHROME;
  const names = override
    ? [override]
    : [
        "chromium",
        "chromium-browser",
        "google-chrome",
        "google-chrome-stable",
        "chrome",
      ];
  const dirs = (process.env.PATH || "").split(delimiter).filter(Boolean);
  for (const name of names) {
    const paths = name.includes("/")
      ? [name]
      : dirs.map((dir) => join(dir, name));
    for (const path of paths) {
      try {
        accessSync(path, constants.X_OK);
        if (!statSync(path).isFile()) continue;
        // Start the Mac app from its bundle so it can find its helpers.
        return process.platform === "darwin" ? realpathSync(path) : path;
      } catch {
        // Try the next path.
      }
    }
  }
  throw new Error(
    override
      ? `Cannot run the configured browser: ${override}. Check REX_CAPTURE_CHROMIUM or REX_CAPTURE_CHROME.`
      : "No Chromium or Chrome executable found on PATH. Install Chromium or set REX_CAPTURE_CHROMIUM to its executable path.",
  );
}

export async function waitFor(read, description, signal) {
  const deadline = performance.now() + 5000;
  while (performance.now() < deadline) {
    signal?.throwIfAborted();
    const result = await read();
    if (result) return result;
    await delay(60, undefined, { signal });
  }
  throw new Error(`Could not capture ${description}.`);
}

function connect(endpoint, onFrame) {
  const socket = new WebSocket(endpoint);
  const opened = once(socket, "open", { signal: AbortSignal.timeout(5000) });
  const pending = new Map();
  function disconnect() {
    for (const request of pending.values()) {
      request.reject(new Error("Browser disconnected during the recording."));
    }
    pending.clear();
  }
  socket.addEventListener("close", disconnect);
  socket.addEventListener("error", disconnect);
  let nextID = 0;
  socket.addEventListener("message", ({ data }) => {
    const message = JSON.parse(data);
    if (message.method === "Page.screencastFrame") {
      onFrame(Buffer.from(message.params.data, "base64"));
      socket.send(
        JSON.stringify({
          id: ++nextID,
          method: "Page.screencastFrameAck",
          params: { sessionId: message.params.sessionId },
        }),
      );
    }
    const request = pending.get(message.id);
    if (request) {
      pending.delete(message.id);
      if (message.error) request.reject(new Error(message.error.message));
      else request.resolve(message.result);
    }
  });

  return {
    async call(method, params = {}) {
      await opened;
      if (socket.readyState !== WebSocket.OPEN) {
        throw new Error("Browser disconnected during the recording.");
      }
      const id = ++nextID;
      const result = Promise.withResolvers();
      pending.set(id, result);
      const timeout = setTimeout(
        () => result.reject(new Error(`Browser did not answer ${method}.`)),
        5000,
      );
      try {
        socket.send(JSON.stringify({ id, method, params }));
        return await result.promise;
      } finally {
        clearTimeout(timeout);
        pending.delete(id);
      }
    },
    close: () => socket.close(),
  };
}

function startProcess(binary, args, options) {
  const child = spawn(binary, args, options);
  const closed = new Promise((resolve) => child.once("close", resolve));
  return { child, closed };
}

async function stopProcess(process) {
  if (!process) return;
  const { child, closed } = process;
  if (child.pid && child.exitCode === null && child.signalCode === null) {
    child.kill();
    await Promise.race([closed, delay(2000, undefined, { ref: false })]);
    if (child.exitCode === null && child.signalCode === null) {
      child.kill("SIGKILL");
    }
  }
  await closed;
}

const page = `<!doctype html><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>
  * { box-sizing: border-box; }
  html, body { margin: 0; height: 100%; overflow: hidden; }
  body { background: #0e141d; color: #e5ecf6; font: 16px system-ui; }
  header { padding: 19px 18px 15px; background: #1b2635; font-weight: 650; }
  main { position: relative; height: calc(100% - 56px); }
  section { padding: 10px; overflow: hidden; font: 13px/19px monospace;
    --vt-palette-7: #e5ecf6; --vt-palette-8: #9baac0; }
  section div { font-family: inherit !important; }
  #origin { padding: 14px; }
  main:has(article:not([hidden])) #origin { opacity: .6; }
  article { position: absolute; display: flex; flex-direction: column; overflow: hidden;
    border: 1px solid #465a76; border-radius: 13px; background: #171e29;
    box-shadow: 0 10px 34px #0a0e16b0; }
  article[hidden] { display: none; }
  h1 { margin: 0; padding: 11px 10px; background: #263348; font-size: 15px; }
  #block { flex: 1; min-height: 0; }
</style><header></header>
<main><section id="origin"></section><article><h1></h1>
<section id="block"></section></article></main>`;

export async function recordViewport(
  {
    video,
    width = 430,
    height = 932,
    sessionTitle = "Rex",
    blockTitle = "Rex block",
    bounds = [0.1, 0.1, 0.8, 0.66],
    mobile = true,
    chrome = findBrowser(),
    ffmpeg = process.env.REX_CAPTURE_FFMPEG || "ffmpeg",
    signal = new AbortController().signal,
  },
  run,
) {
  signal.throwIfAborted();
  const output = dirname(video);
  await mkdir(output, { recursive: true });
  const work = await mkdtemp(join(tmpdir(), "rex-viewport-"));
  const profile = join(work, "record-browser");
  const browser = startProcess(
    chrome,
    [
      "--headless",
      "--no-sandbox",
      "--disable-dev-shm-usage",
      "--remote-debugging-port=0",
      `--user-data-dir=${profile}`,
      `--window-size=${width},${height}`,
      "about:blank",
    ],
    { env: { ...process.env, TMPDIR: work }, stdio: "ignore" },
  );
  let browserSession, recorder, timer, lastFrame;
  const movie = join(work, "viewport.mp4");
  const staged = join(output, `.${basename(work)}.mp4`);
  const cancel = addAbortListener(signal, () => {
    browserSession?.close();
    recorder?.child.kill();
    browser.child.kill();
  });
  try {
    await once(browser.child, "spawn", { signal });
    const endpoint = await waitFor(
      async () => {
        const portFile = await readFile(
          join(profile, "DevToolsActivePort"),
          "utf8",
        ).catch(() => "");
        if (!portFile) return;
        const port = portFile.split("\n")[0];
        const tabs = await fetch(`http://127.0.0.1:${port}/json/list`, {
          signal,
        }).then((response) => response.json());
        return tabs.find((tab) => tab.type === "page")?.webSocketDebuggerUrl;
      },
      "a browser recording tab",
      signal,
    );
    browserSession = connect(endpoint, (frame) => {
      lastFrame = frame;
    });
    const send = browserSession.call;
    await send("Emulation.setDeviceMetricsOverride", {
      width,
      height,
      screenWidth: width,
      screenHeight: height,
      deviceScaleFactor: 1,
      mobile,
    });
    const { frameTree } = await send("Page.getFrameTree");
    await send("Page.setDocumentContent", {
      frameId: frameTree.frame.id,
      html: page,
    });
    async function evaluate(expression) {
      const { result, exceptionDetails } = await send("Runtime.evaluate", {
        expression,
        returnByValue: true,
      });
      if (exceptionDetails) throw new Error(exceptionDetails.text);
      return result.value;
    }
    const dimensions = await evaluate(`(() => {
      const [left, top, width, height] = ${JSON.stringify(bounds)};
      const article = document.querySelector("article");
      Object.assign(article.style, {
        left: left * 100 + "%", top: top * 100 + "%",
        width: width * 100 + "%", height: height * 100 + "%"
      });
      document.querySelector("header").textContent = ${JSON.stringify(sessionTitle)};
      document.querySelector("h1").textContent = ${JSON.stringify(blockTitle)};
      const block = document.getElementById("block");
      const cell = document.createElement("span");
      cell.textContent = "M";
      block.append(cell);
      const metrics = cell.getBoundingClientRect();
      cell.remove();
      const bounds = block.getBoundingClientRect();
      const origin = document.getElementById("origin");
      const main = origin.parentElement;
      return { width: innerWidth, height: innerHeight,
        columns: Math.floor((bounds.width - 20) / metrics.width),
        rows: Math.floor((bounds.height - 20) / 19),
        originColumns: Math.floor((origin.clientWidth - 28) / metrics.width),
        originRows: Math.floor((main.clientHeight - 28) / 19) };
    })()`);
    if (
      dimensions.width !== width ||
      dimensions.height !== height ||
      Math.min(dimensions.columns, dimensions.rows) <= 0
    )
      throw new Error(
        "Browser did not lay out the block in the requested viewport.",
      );
    await evaluate('document.querySelector("article").hidden = true');

    await send("Page.startScreencast", {
      format: "jpeg",
      quality: 92,
      everyNthFrame: 1,
      maxWidth: width,
      maxHeight: height,
    });
    await waitFor(() => lastFrame, "the first viewport frame", signal);
    recorder = startProcess(
      ffmpeg,
      [
        "-loglevel",
        "error",
        "-y",
        "-f",
        "image2pipe",
        "-framerate",
        "30",
        "-c:v",
        "mjpeg",
        "-i",
        "pipe:0",
        "-vf",
        "setsar=1",
        "-c:v",
        "libx264",
        "-pix_fmt",
        "yuv420p",
        "-movflags",
        "+faststart",
        movie,
      ],
      { stdio: ["pipe", "ignore", "inherit"] },
    );
    const encoder = recorder.child;
    encoder.stdin.on("error", () => {});
    await once(encoder, "spawn", { signal });
    timer = setInterval(() => {
      if (!encoder.stdin.writableNeedDrain && !encoder.stdin.destroyed)
        encoder.stdin.write(lastFrame);
    }, 1000 / 30);

    let lastHTML;
    const render = async (html, overlay) => {
      const state = JSON.stringify({ html, overlay });
      if (state === lastHTML) return;
      await evaluate(`(() => {
        const {html, overlay} = ${state};
        document.querySelector("article").hidden = !overlay;
        document.getElementById(overlay ? "block" : "origin").innerHTML = html;
      })()`);
      lastHTML = state;
    };
    const captureStill = async (file) => {
      const { data } = await send("Page.captureScreenshot", { format: "png" });
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, Buffer.from(data, "base64"));
    };
    await run(dimensions, render, captureStill);
    clearInterval(timer);
    encoder.stdin.end();
    const code = await recorder.closed;
    signal.throwIfAborted();
    if (code !== 0) throw new Error("FFmpeg could not record the viewport.");
    await copyFile(movie, staged);
    signal.throwIfAborted();
    await rename(staged, video);
  } finally {
    cancel[Symbol.dispose]();
    clearInterval(timer);
    browserSession?.close();
    await Promise.all([stopProcess(recorder), stopProcess(browser)]);
    await rm(staged, { force: true });
    await rm(work, { recursive: true, force: true });
  }
}
