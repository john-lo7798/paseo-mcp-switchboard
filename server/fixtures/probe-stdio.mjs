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
