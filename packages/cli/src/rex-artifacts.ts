import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { engineArgs } from "./runtime.ts";

export const ARTIFACT_LIMIT = 64 * 1024;
const GUEST_FOLDER = "/tmp/agent-sandbox-artifacts";
const FILE_NAME = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}\.txt$/;

type Operation = "metadata" | "absent" | "read" | "write";

// Run the same filesystem checks on both sides of Podman exec.
export function artifactFile(
  fs: typeof import("node:fs"),
  operation: Operation,
  folder: string,
  name: string,
  limit: number,
  value?: string | Buffer,
  guest = false,
): Buffer {
  const {
    O_DIRECTORY,
    O_NOFOLLOW,
    O_NONBLOCK,
    O_RDONLY,
    O_WRONLY,
    O_CREAT,
    O_EXCL,
  } = fs.constants;
  const fdPath = (fd: number) => "/proc/self/fd/" + fd;
  const parts = folder.split("/");
  if (
    parts.shift() !== "" ||
    parts.some((part) => !part || part === "." || part === "..") ||
    !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}\.txt$/.test(name)
  )
    throw new Error("Invalid artifact path");

  let directory = fs.openSync("/", O_DIRECTORY | O_RDONLY);
  try {
    const mount = (fd: number) => {
      const id = fs
        .readFileSync("/proc/self/fdinfo/" + fd, "utf8")
        .match(/^mnt_id:\s+(\d+)$/m)?.[1];
      if (!id) throw new Error("Could not identify artifact mount");
      return id;
    };
    const rootMount = guest ? mount(directory) : undefined;
    const checkMount = (fd: number) => {
      if (guest && mount(fd) !== rootMount)
        throw new Error(
          "Guest artifacts must stay on the guest root filesystem",
        );
    };
    for (const part of parts) {
      const next = fs.openSync(
        fdPath(directory) + "/" + part,
        O_DIRECTORY | O_NOFOLLOW | O_RDONLY,
      );
      fs.closeSync(directory);
      directory = next;
      checkMount(directory);
    }
    const info = fs.fstatSync(directory);
    const uid = process.getuid?.();
    if (info.uid !== uid || (info.mode & 0o777) !== 0o700)
      throw new Error(
        "Artifact folder must be owned by the current user with mode 0700",
      );
    const path = fdPath(directory) + "/" + name;
    if (operation === "absent") {
      if (fs.lstatSync(path, { throwIfNoEntry: false }))
        throw new Error("Artifact destination already exists");
      return Buffer.alloc(0);
    }
    if (operation === "write") {
      if (!Buffer.isBuffer(value) || value.length > limit)
        throw new Error("Invalid artifact size");
      const fd = fs.openSync(
        path,
        O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW,
        0o600,
      );
      try {
        fs.writeFileSync(fd, value);
      } catch (error) {
        const opened = fs.fstatSync(fd, { bigint: true });
        const entry = fs.lstatSync(path, {
          bigint: true,
          throwIfNoEntry: false,
        });
        if (entry?.dev === opened.dev && entry.ino === opened.ino)
          fs.unlinkSync(path);
        throw error;
      } finally {
        fs.closeSync(fd);
      }
      return Buffer.alloc(0);
    }
    const fd = fs.openSync(path, O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
    try {
      checkMount(fd);
      const identity = () => {
        const info = fs.fstatSync(fd, { bigint: true });
        if (
          !info.isFile() ||
          info.nlink !== 1n ||
          info.uid !== BigInt(uid) ||
          info.size > BigInt(limit)
        )
          throw new Error(
            "Artifact must be an owned regular file with one link and within the size limit",
          );
        return [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join(
          ":",
        );
      };
      const before = identity();
      if (operation === "metadata") return Buffer.from(before);
      if (before !== value) throw new Error("Artifact changed after review");
      const buffer = Buffer.alloc(limit + 1);
      let size = 0;
      while (size < buffer.length) {
        const count = fs.readSync(fd, buffer, size, buffer.length - size, null);
        if (!count) break;
        size += count;
      }
      if (size > limit || before !== identity())
        throw new Error("Artifact changed during transfer");
      return buffer.subarray(0, size);
    } finally {
      fs.closeSync(fd);
    }
  } finally {
    fs.closeSync(directory);
  }
}

export type ArtifactSide = (
  operation: Operation,
  name: string,
  value?: string | Buffer,
) => Buffer;

export function guestArtifacts(id: string): ArtifactSide {
  const helper = `
const fs = require("node:fs");
try {
  const [operation, folder, name, limit, identity] = process.argv.slice(1);
  const value = operation === "write" ? fs.readFileSync(0) : identity;
  process.stdout.write((${artifactFile.toString()})(fs, operation, folder, name, Number(limit), value, true));
} catch {
  process.exitCode = 1;
}`;
  return (operation, name, value) => {
    try {
      return execFileSync(
        "podman",
        engineArgs("podman", [
          "exec",
          ...(operation === "write" ? ["-i"] : []),
          "--workdir",
          "/",
          "--env",
          "NODE_OPTIONS=",
          id,
          "/usr/bin/node",
          "--input-type=commonjs",
          "-e",
          helper,
          "--",
          operation,
          GUEST_FOLDER,
          name,
          String(ARTIFACT_LIMIT),
          ...(typeof value === "string" ? [value] : []),
        ]),
        {
          input: Buffer.isBuffer(value) ? value : undefined,
          stdio: ["pipe", "pipe", "ignore"],
          maxBuffer: ARTIFACT_LIMIT + 1,
          timeout: 10_000,
        },
      );
    } catch {
      throw new Error(
        "Guest artifact check failed. Check the private folder, file type, size and destination.",
      );
    }
  };
}

export function artifactReview(
  id: string,
  direction: string,
  name: string,
  guest: ArtifactSide,
  approval?: string,
  hostFolder = join(homedir(), "agent-sandbox-artifacts"),
) {
  if (
    !FILE_NAME.test(name) ||
    (direction !== "import" && direction !== "export")
  )
    throw new Error("Choose import or export and a single .txt artifact name");
  const host: ArtifactSide = (op, file, value) =>
    artifactFile(fs, op, hostFolder, file, ARTIFACT_LIMIT, value);
  const importing = direction === "import";
  const [read, write] = importing ? [host, guest] : [guest, host];
  const identity = read("metadata", name).toString("utf8");
  if (!/^\d+:\d+:\d+:-?\d+:-?\d+$/.test(identity))
    throw new Error("Invalid artifact identity");
  write("absent", name);
  const hostPath = join(hostFolder, name);
  const guestPath = GUEST_FOLDER + "/" + name;
  const review = {
    source: importing ? "Host " + hostPath : "Guest " + guestPath,
    destination: importing ? "Guest " + guestPath : "Host " + hostPath,
    bytes: Number(identity.split(":")[2]),
  };
  if (review.bytes > ARTIFACT_LIMIT)
    throw new Error("Artifact exceeds the size limit");
  const reviewId = createHash("sha256")
    .update(JSON.stringify([id, direction, review, identity]))
    .digest("hex");
  if (approval === undefined) return { ...review, review_id: reviewId };
  if (approval !== reviewId)
    throw new Error("Artifact review changed. Review the transfer again.");
  const contents = read("read", name, identity);
  if (contents.length !== review.bytes)
    throw new Error("Artifact size changed after review");
  const text = new TextDecoder("utf-8", { fatal: true }).decode(contents);
  for (const character of text) {
    const code = character.charCodeAt(0);
    if (
      (code < 32 && !"\t\n\r".includes(character)) ||
      (code >= 127 && code <= 159)
    )
      throw new Error("Artifacts must contain plain UTF-8 text");
  }
  write("write", name, contents);
  return { ...review, transferred: true };
}
