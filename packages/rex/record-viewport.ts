import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { executable } from "../../scripts/process.ts";

const page = `<!doctype html><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; media-src blob:">
<style>
* { box-sizing: border-box; }
body { margin: 0; background: #0e141d; color: #eaf2f8; }
main { border: 1px solid #526885; border-radius: 12px; background: #182230;
  position: absolute; inset: 16px; overflow: hidden; }
header { padding: 10px 12px; background: #26354a; font: 600 15px system-ui; }
section { padding: 10px 12px; font: 15px/21px monospace; overflow: hidden;
  height: calc(100% - 40px); --vt-palette-7: #eaf2f8; --vt-palette-8: #bdc9d7; }
</style>
<main><header>Rex · Agent Sandbox</header><section></section></main>`;

function chromeBinary() {
  if (process.env.REX_CAPTURE_CHROME) return process.env.REX_CAPTURE_CHROME;
  const app = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
  return process.platform === "darwin" && existsSync(app)
    ? app
    : executable("google-chrome");
}

async function browserPage(portFile: string) {
  for (let retry = 0; retry < 100; retry++) {
    if (existsSync(portFile)) {
      const port = readFileSync(portFile, "utf8").split("\n")[0];
      if (/^\d+$/.test(port)) {
        const response = await fetch(`http://127.0.0.1:${port}/json/list`, {
          signal: AbortSignal.timeout(2_000),
        });
        const tabs: { type: string; webSocketDebuggerUrl?: string }[] =
          await response.json();
        const tab = tabs.find(({ type }) => type === "page");
        if (tab?.webSocketDebuggerUrl) return tab.webSocketDebuggerUrl;
      }
    }
    await delay(50);
  }
  throw new Error("Chrome did not open a capture tab.");
}

async function devTools(endpoint: string) {
  const socket = new WebSocket(endpoint);
  await once(socket, "open", { signal: AbortSignal.timeout(5_000) });
  let id = 0;
  const pending = new Map<
    number,
    ReturnType<typeof Promise.withResolvers<unknown>>
  >();
  socket.addEventListener("message", ({ data }) => {
    const reply = JSON.parse(data);
    const request = pending.get(reply.id);
    if (reply.error) request?.reject(new Error(reply.error.message));
    else request?.resolve(reply.result);
  });
  socket.addEventListener("close", () => {
    for (const request of pending.values())
      request.reject(new Error("Chrome closed during capture."));
  });
  async function call<T>(method: string, params = {}, limit = 5_000) {
    const request = Promise.withResolvers<unknown>();
    const key = ++id;
    pending.set(key, request);
    const timer = setTimeout(
      () => request.reject(new Error(`Chrome did not answer ${method}.`)),
      limit,
    );
    try {
      socket.send(JSON.stringify({ id: key, method, params }));
      return (await request.promise) as T;
    } finally {
      clearTimeout(timer);
      pending.delete(key);
    }
  }
  return { call, close: () => socket.close() };
}

export type Viewport = {
  columns: number;
  rows: number;
  show: (html: string, still?: string) => Promise<void>;
};

export async function recordViewport(
  profile: string,
  output: string,
  width: number,
  height: number,
  run: (viewport: Viewport) => Promise<void>,
) {
  const browser = spawn(
    chromeBinary(),
    [
      "--headless",
      "--no-sandbox",
      "--disable-dev-shm-usage",
      "--disable-background-networking",
      "--disable-background-timer-throttling",
      "--autoplay-policy=no-user-gesture-required",
      "--remote-debugging-port=0",
      `--user-data-dir=${profile}`,
      "about:blank",
    ],
    { env: { ...process.env, TMPDIR: "/tmp" }, stdio: "ignore" },
  );
  const closed = once(browser, "close");
  void closed.catch(() => {});
  let client: Awaited<ReturnType<typeof devTools>> | undefined;
  try {
    await once(browser, "spawn");
    client = await devTools(
      await browserPage(join(profile, "DevToolsActivePort")),
    );
    const { call } = client;
    async function evaluate<T>(expression: string, limit?: number) {
      const reply = await call<{
        result: { value: T };
        exceptionDetails?: {
          exception?: { description: string };
          text: string;
        };
      }>(
        "Runtime.evaluate",
        { expression, awaitPromise: true, returnByValue: true },
        limit,
      );
      if (reply.exceptionDetails)
        throw new Error(
          reply.exceptionDetails.exception?.description ??
            reply.exceptionDetails.text,
        );
      return reply.result.value;
    }
    await call("Emulation.setDeviceMetricsOverride", {
      width,
      height,
      deviceScaleFactor: 1,
      mobile: false,
    });
    const tree = await call<{ frameTree: { frame: { id: string } } }>(
      "Page.getFrameTree",
    );
    await call("Page.setDocumentContent", {
      frameId: tree.frameTree.frame.id,
      html: page,
    });
    const dimensions = await evaluate<{
      columns: number;
      rows: number;
    }>(`(() => {
      const section = document.querySelector("section");
      const cell = document.createElement("span");
      cell.textContent = "M";
      section.append(cell);
      const width = cell.getBoundingClientRect().width;
      cell.remove();
      const style = getComputedStyle(section);
      return {
        columns: Math.floor((section.clientWidth - 24) / width),
        rows: Math.floor((section.clientHeight - 20) / parseFloat(style.lineHeight))
      };
    })()`);
    assert.ok(dimensions.columns > 0 && dimensions.rows > 0);
    await evaluate(`(() => {
      const canvas = document.createElement("canvas");
      canvas.width = ${width}; canvas.height = ${height};
      const ctx = canvas.getContext("2d");
      const stream = canvas.captureStream(0);
      const track = stream.getVideoTracks()[0];
      const recorder = new MediaRecorder(stream, {
        mimeType: "video/webm;codecs=vp8",
        videoBitsPerSecond: 3000000
      });
      const chunks = [];
      recorder.ondataavailable = ({ data }) => chunks.push(data);
      window.movie = { ctx, recorder, chunks, track };
    })()`);
    const show = async (html: string, still?: string) => {
      await evaluate(
        `document.querySelector("section").innerHTML = ${JSON.stringify(html)}; void 0`,
      );
      const { data } = await call<{ data: string }>("Page.captureScreenshot", {
        format: "png",
      });
      if (still) {
        const png = Buffer.from(data, "base64");
        assert.equal(png.readUInt32BE(16), width);
        assert.equal(png.readUInt32BE(20), height);
        writeFileSync(`${output}-${still}.png`, png);
      }
      await evaluate(`(async () => {
        const image = new Image();
        image.src = "data:image/png;base64,${data}";
        await image.decode();
        movie.frame = image;
        if (movie.recorder.state === "inactive") {
          movie.recorder.start();
          movie.timer = setInterval(() => {
            movie.track.requestFrame();
            movie.ctx.drawImage(movie.frame, 0, 0);
          }, 100);
        }
      })()`);
      await delay(850);
    };
    await run({ ...dimensions, show });
    const encoded = await evaluate<string>(
      `(async () => {
      const { recorder, chunks, timer, track } = movie;
      clearInterval(timer);
      await new Promise((resolve) => {
        recorder.onstop = resolve;
        recorder.stop();
      });
      track.stop();
      movie.blob = new Blob(chunks, { type: "video/webm" });
      return await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result.split(",")[1]);
        reader.onerror = reject;
        reader.readAsDataURL(movie.blob);
      });
    })()`,
      10_000,
    );
    assert.ok(encoded.length > 1024, "Chrome returned an empty recording.");
    const elapsed = await evaluate<number>(
      `(async () => {
      const video = document.createElement("video");
      video.muted = true;
      video.playbackRate = 4;
      video.style.position = "absolute";
      video.style.top = "0";
      document.body.append(video);
      video.src = URL.createObjectURL(movie.blob);
      const played = new Promise((resolve, reject) => {
        video.ontimeupdate = () => {
          if (video.currentTime >= 2) resolve(video.currentTime);
        };
        video.onerror = () => reject(new Error("Captured video could not play."));
      });
      await video.play();
      const elapsed = await played;
      video.pause();
      if (video.videoWidth !== ${width} || video.videoHeight !== ${height})
        throw new Error("Captured video has the wrong dimensions.");
      return elapsed;
    })()`,
      20_000,
    );
    assert.ok(elapsed >= 2, "The recording ended too soon.");
    writeFileSync(`${output}.webm`, Buffer.from(encoded, "base64"));
  } finally {
    client?.close();
    if (browser.exitCode === null && browser.signalCode === null) {
      browser.kill();
    }
    await closed;
  }
}
