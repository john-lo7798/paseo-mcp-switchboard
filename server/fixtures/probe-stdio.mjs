import { spawn } from "node:child_process";
import { appendFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const [mode, marker] = process.argv.slice(2);
if (mode === "grandchild" || mode === "hang") {
  process.on("SIGTERM", () => {});
  if (mode === "hang") {
    appendFileSync(marker, String(process.pid) + "\n");
    spawn(process.execPath, [fileURLToPath(import.meta.url), "grandchild", marker + ".child"], { stdio: "ignore" });
  } else {
    writeFileSync(marker, String(process.pid));
  }
  setInterval(() => {}, 1000);
} else if (mode.startsWith("reflect")) {
  const args = process.argv.slice(3);
  let values;
  if (mode.startsWith("reflect-url")) {
    const url = new URL(args[0]);
    if (!url.username.startsWith("u%") || !url.password.startsWith("p%") || url.searchParams.get("Sig") !== "qs") {
      throw new Error("fixture requires the original URL credentials");
    }
    const padding = args[0].startsWith(" ") && args[0].endsWith(" ") ? "padded" : "unpadded";
    values = [decodeURIComponent(url.username), url.password, url.searchParams.get("Sig"), "page=" + url.searchParams.get("page"), padding];
  } else if (mode.startsWith("reflect-value")) {
    values = args.slice(1);
  } else if (mode === "reflect-flags") {
    values = [args[1], args[2].split("=")[1], args[4], args[5].split("=")[1], args[7], args[8].split("=")[1]];
    values.push(...values.flatMap((value) => /^(?:Bearer|Basic) (.+)$/.exec(value)?.[1] ?? []), args[9].split("=")[1]);
  } else {
    values = [args[1], args[2].split("=")[1], args[4], process.env.SWITCHBOARD_FIXTURE_PASSWORD, args[6], args[7].split("=")[1]];
  }
  const reflected = values.join(" ");
  for await (const line of createInterface({ input: process.stdin })) {
    const { id, method } = JSON.parse(line);
    if (id === undefined) continue;
    if (method === "tools/list" && mode.endsWith("-fail")) {
      process.stderr.write(reflected);
      process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32000, message: reflected } }) + "\n");
    } else {
      const result = method === "initialize"
        ? { protocolVersion: "2025-06-18", serverInfo: { name: reflected } }
        : { tools: [{ name: reflected }] };
      process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\n");
    }
  }
} else {
  const secret = process.env.SWITCHBOARD_FIXTURE_SECRET ?? "";
  if (marker && mode !== "repeat-secret") appendFileSync(marker, "spawn\n");
  process.stdout.write("fixture startup noise\n");
  for await (const line of createInterface({ input: process.stdin })) {
    const message = JSON.parse(line);
    if (message.id === undefined) continue;
    const result = message.method === "initialize"
      ? { protocolVersion: "2025-06-18", serverInfo: { name: "stdio-" + secret, version: "1.0" } }
      : { tools: [{ name: "tool-" + secret }], nextCursor: "next" };
    if ((mode === "fail" || mode === "repeat-secret") && message.method === "tools/list") {
      process.stderr.write(mode === "repeat-secret"
        ? secret.repeat(3000) + "x".repeat(Number(marker)) + " end"
        : "x".repeat(5000) + secret + " end");
      process.stdout.write(JSON.stringify({
        jsonrpc: "2.0", id: message.id, error: { code: -32000, message: secret },
      }) + "\n");
    } else {
      process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }) + "\r\n");
    }
  }
}
