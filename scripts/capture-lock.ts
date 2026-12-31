import { lstatSync, mkdirSync, readdirSync, rmdirSync } from "node:fs";

export function captureLock(path: string) {
  try {
    mkdirSync(path, 0o700);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    const stat = lstatSync(path);
    if (!stat.isDirectory() || stat.uid !== process.getuid?.()) throw error;
    const entries = readdirSync(path);
    const owner = entries[0];
    if (entries.length !== 1 || !/^[1-9]\d*$/.test(owner)) throw error;
    try {
      process.kill(Number(owner), 0);
      throw new Error("Another capture is running");
    } catch (probe) {
      if ((probe as NodeJS.ErrnoException).code !== "ESRCH") throw probe;
    }
    // Competing callers must remove the same dead owner's marker to proceed.
    rmdirSync(`${path}/${owner}`);
  }
  const marker = `${path}/${process.pid}`;
  mkdirSync(marker, 0o700);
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
