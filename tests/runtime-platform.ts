export function runtimePlatform(
  platform: "darwin" | "linux",
  uid?: number,
): string {
  let code = `Object.defineProperty(process, "platform", { value: "${platform}" })`;
  if (uid !== undefined) code += `;process.getuid = () => ${uid}`;
  return `${process.env.NODE_OPTIONS ?? ""} --import=data:text/javascript,${encodeURIComponent(code)}`;
}
