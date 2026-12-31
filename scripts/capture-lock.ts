import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmdirSync,
} from "node:fs";

export function captureLock(path: string) {
  try {
    mkdirSync(path, 0o700);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    const stat = lstatSync(path);
    if (!stat.isDirectory() || stat.uid !== process.getuid?.()) throw error;
    const entries = readdirSync(path);
    // Quick Open holds this shared directory empty during a live capture.
    const owner = entries[0];
    const match = /^([1-9]\d*)-[a-zA-Z0-9]{6}$/.exec(owner);
    if (entries.length !== 1 || !match) throw error;
    try {
      process.kill(Number(match[1]), 0);
      throw new Error("Another capture is running");
    } catch (probe) {
      if ((probe as NodeJS.ErrnoException).code !== "ESRCH") throw probe;
    }
    // Competing callers must remove the same dead owner's marker to proceed.
    rmdirSync(`${path}/${owner}`);
  }
  const marker = mkdtempSync(`${path}/${process.pid}-`);
  const stop = new AbortController();
  const cancel = () => stop.abort();
  process.on("SIGINT", cancel);
  process.on("SIGTERM", cancel);
  process.once("exit", () => {
    rmdirSync(marker);
    rmdirSync(path);
  });
  return stop.signal;
}
