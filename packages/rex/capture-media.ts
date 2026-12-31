import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { executable } from "../../scripts/process.ts";

export const ffmpeg = process.env.REX_CAPTURE_FFMPEG || "ffmpeg";

export function checkEncoder() {
  executable("ffprobe");
  const encoders = execFileSync(ffmpeg, ["-v", "error", "-encoders"], {
    encoding: "utf8",
  });
  assert.match(
    encoders,
    /\blibx264\b/,
    "Rex capture requires FFmpeg with libx264.",
  );
}

export function pngSize(file: string) {
  const png = readFileSync(file);
  assert.equal(png.toString("hex", 0, 8), "89504e470d0a1a0a");
  return [png.readUInt32BE(16), png.readUInt32BE(20)];
}

export function verifyMovie(video: string, width: number, height: number) {
  const probe = JSON.parse(
    execFileSync(
      "ffprobe",
      [
        "-v",
        "error",
        "-show_entries",
        "stream=codec_type,width,height,duration",
        "-of",
        "json",
        video,
      ],
      { encoding: "utf8" },
    ),
  );
  assert.equal(probe.streams.length, 1);
  const [stream] = probe.streams;
  assert.equal(stream.codec_type, "video");
  assert.equal(stream.width, width);
  assert.equal(stream.height, height);
  assert.ok(Number(stream.duration) >= 2);
  execFileSync(ffmpeg, [
    "-v",
    "error",
    "-xerror",
    "-i",
    video,
    "-f",
    "null",
    "-",
  ]);
}
