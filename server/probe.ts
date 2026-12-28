import { spawnProcess, terminateProcess } from "@getpaseo/plugin/server";
import { once } from "node:events";
import { homedir } from "node:os";
import { addAbortSignal } from "node:stream";
import { StringDecoder } from "node:string_decoder";
import { setTimeout as delay } from "node:timers/promises";
import type { ProbeResult } from "../shared/connection-contracts.ts";
import { redactableFields, redactValues, secretArgumentValues, secretUrlValues } from "../shared/redact.ts";
import { isRecord, type McpServerConfig } from "../shared/switchboard.ts";
import { PLUGIN_VERSION } from "../shared/version.ts";
import { nodeAbortSignal } from "./abort-signal.ts";
import { createStderrTail } from "./stderr-tail.ts";

const VERSION = "2025-11-25";
const SUPPORTED_VERSIONS = new Set([VERSION, "2025-06-18", "2025-03-26", "2024-11-05"]);
const MAX_FRAME_BYTES = 1024 * 1024;

type StdioConfig = Extract<McpServerConfig, { type: "stdio" }>;
type HttpConfig = Extract<McpServerConfig, { type: "http" }>;
type WireMessage = { jsonrpc: "2.0"; id?: number; method: string; params?: object };
type Transport = {
  send(message: WireMessage, version?: string): Promise<unknown>;
  close(version?: string): Promise<void>;
  stderrTail?: () => string;
};
type Stage = NonNullable<ProbeResult["stage"]>;
type ProbeCode = NonNullable<ProbeResult["message"]>;

class ProbeFailure extends Error {
  constructor(readonly stage: Stage, readonly code: ProbeCode, readonly needsLogin = false, readonly status?: number) {
    super(code);
  }
}

async function* lines(chunks: AsyncIterable<Uint8Array>, sse = false) {
  const decoder = new StringDecoder("utf8");
  const delimiter = sse ? /\r\n|[\r\n]/g : /\n/g;
  let pending = "";
  let previousCR = false;
  for await (const chunk of chunks) {
    const decoded = decoder.write(Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength));
    if (!decoded) continue;
    const text: string = pending + (previousCR && decoded.startsWith("\n") ? decoded.slice(1) : decoded);
    let start = 0;
    for (const match of text.matchAll(delimiter)) {
      const line = text.slice(start, match.index);
      if (Buffer.byteLength(line) > MAX_FRAME_BYTES) throw new Error("frameTooLarge");
      yield sse ? line : line.replace(/\r$/, "");
      start = match.index + match[0].length;
    }
    pending = text.slice(start);
    if (Buffer.byteLength(pending) > MAX_FRAME_BYTES) throw new Error("frameTooLarge");
    previousCR = sse && text.endsWith("\r");
  }
  pending += decoder.end();
  if (Buffer.byteLength(pending) > MAX_FRAME_BYTES) throw new Error("frameTooLarge");
  if (pending) yield pending;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    // A stdio server may write non-JSON startup output.
    return undefined;
  }
}

function isReply(value: unknown, id: number): value is Record<string, unknown> {
  return isRecord(value) && value.jsonrpc === "2.0" && value.id === id;
}

async function readReply(messages: AsyncGenerator<unknown>, id: number) {
  for (;;) {
    const next = await messages.next();
    if (next.done) return undefined;
    if (isReply(next.value, id)) return next.value.error === undefined ? next.value.result : undefined;
  }
}

async function* responseChunks(response: Response) {
  const reader = response.body?.getReader();
  if (!reader) return;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      yield value;
    }
  } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

async function* sseMessages(response: Response) {
  let data: string[] = [];
  let bytes = 0;
  for await (const line of lines(responseChunks(response), true)) {
    if (!line) {
      const payload = data.join("\n");
      if (payload.trim()) yield parseJson(payload);
      data = [];
      bytes = 0;
    } else if (line === "data" || line.startsWith("data:")) {
      const value = line.slice(5).replace(/^ /, "");
      bytes += Buffer.byteLength(value) + 1;
      if (bytes > MAX_FRAME_BYTES) throw new Error("frameTooLarge");
      data.push(value);
    }
  }
}

async function jsonResponse(response: Response): Promise<unknown> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of responseChunks(response)) {
    size += chunk.byteLength;
    if (size > MAX_FRAME_BYTES) throw new Error("frameTooLarge");
    chunks.push(chunk);
  }
  return parseJson(Buffer.concat(chunks, size).toString("utf8"));
}

function httpTransport(config: HttpConfig, signal: AbortSignal, managed: boolean | "composio"): Transport {
  let sessionId: string | null = null;
  function headers(version?: string) {
    const result = new Headers(config.headers);
    result.set("Accept", "application/json, text/event-stream");
    result.delete("Mcp-Session-Id");
    result.delete("MCP-Protocol-Version");
    if (sessionId) result.set("Mcp-Session-Id", sessionId);
    if (version) result.set("MCP-Protocol-Version", version);
    return result;
  }

  return {
    async send(message, version) {
      const requestHeaders = headers(version);
      requestHeaders.set("Content-Type", "application/json");
      let response: Response;
      try {
        response = await fetch(config.url, {
          method: "POST", headers: requestHeaders, body: JSON.stringify(message), redirect: "manual", signal,
        });
      } catch {
        throw new ProbeFailure("connect", "probeConnectFailed");
      }
      if (!response.ok || message.id === undefined) {
        void response.body?.cancel().catch(() => {});
        if (response.status >= 300 && response.status < 400) throw new ProbeFailure("connect", "probeRedirect");
        if (response.status === 403 && managed && response.headers.get("X-Switchboard-OAuth-Status") === "needs-login") {
          throw new ProbeFailure("auth", managed === "composio" ? "probeComposioLogin" : "probeOAuthLogin", true);
        }
        if (response.status === 401) {
          const challenge = (response.headers.get("WWW-Authenticate") ?? "").replace(/"(?:[^"\\]|\\.)*"/g, '""');
          const bearer = /(?:^|,)\s*Bearer(?:\s|,|$)/i.test(challenge);
          throw new ProbeFailure("auth", bearer ? "probeAuthRequired" : "probeUnauthorized", bearer);
        }
        if (response.status === 403) throw new ProbeFailure("auth", "probeForbidden");
        // The local gateway marks its own 502 to tell it apart from one sent by the upstream server.
        if (managed && response.headers.has("X-Switchboard-Gateway-Error")) throw new ProbeFailure("connect", "probeConnectFailed");
        if (!response.ok) throw new ProbeFailure("connect", "probeHttpError", false, response.status);
        return;
      }

      if (message.method === "initialize") sessionId = response.headers.get("Mcp-Session-Id");
      const type = response.headers.get("Content-Type")?.split(";", 1)[0].trim().toLowerCase();
      if (type === "text/event-stream") {
        const messages = sseMessages(response);
        try {
          return await readReply(messages, message.id);
        } finally {
          await messages.return(undefined);
        }
      }
      if (type === "application/json") {
        const reply = await jsonResponse(response);
        if (isReply(reply, message.id) && reply.error === undefined) return reply.result;
      } else {
        void response.body?.cancel().catch(() => {});
      }
    },
    async close(version) {
      if (!sessionId) return;
      try {
        const response = await fetch(config.url, {
          method: "DELETE", headers: headers(version), redirect: "manual", signal: nodeAbortSignal.timeout(500),
        });
        void response.body?.cancel().catch(() => {});
      } catch {
        // Session shutdown is best effort.
      }
    },
  };
}

async function* stdioMessages(stdout: AsyncIterable<Uint8Array>) {
  for await (const line of lines(stdout)) yield parseJson(line);
}

function signalGroup(pid: number, signal: NodeJS.Signals) {
  try {
    return process.kill(-pid, signal);
  } catch {
    return false;
  }
}

function stdioTransport(config: StdioConfig, signal: AbortSignal, env: NodeJS.ProcessEnv, secrets: readonly string[]): Transport {
  const windows = process.platform === "win32";
  const stderr = createStderrTail(secrets);
  const child = spawnProcess(config.command, config.args ?? [], {
    stdio: "pipe", env, cwd: homedir(), detached: !windows,
  });
  const started = once(child, "spawn", { signal });
  child.on("error", () => {});
  child.stdin.on("error", () => {});
  addAbortSignal(signal, child.stdout).on("error", () => {});
  const messages = stdioMessages(child.stdout);
  child.stderr.on("data", stderr.write);

  return {
    async send(message) {
      try {
        await started;
      } catch {
        throw new ProbeFailure("spawn", "probeSpawnFailed");
      }
      if (signal.aborted) throw new Error("aborted");
      await new Promise<void>((resolve, reject) => {
        child.stdin.write(JSON.stringify(message) + "\n", (error) => error ? reject(error) : resolve());
      });
      if (message.id !== undefined) return readReply(messages, message.id);
    },
    async close() {
      child.stdin.end();
      const pid = child.pid;
      if (pid !== undefined) {
        await delay(200);
        if (windows) {
          await Promise.race([
            terminateProcess(child).catch(() => {}),
            delay(1200, undefined, { ref: false }),
          ]);
        } else if (signalGroup(pid, "SIGTERM")) {
          await delay(1000);
          signalGroup(pid, "SIGKILL");
        }
      }
      child.stdout.destroy();
      child.stderr.destroy();
    },
    stderrTail: stderr.finish,
  };
}

export async function probeConnection(config: McpServerConfig, parent: AbortSignal, timeoutMs?: number, managed: boolean | "composio" = false): Promise<ProbeResult> {
  const started = performance.now();
  const elapsed = () => Math.round(performance.now() - started);
  if (config.type === "sse") return { ok: false, ms: elapsed(), stage: "unsupported", message: "probeSseUnsupported" };
  const deadline = nodeAbortSignal.timeout(timeoutMs ?? (config.type === "stdio" ? 60_000 : 20_000));
  const signal = nodeAbortSignal.any([parent, deadline]);
  const env = config.type === "stdio" ? { ...process.env, ...config.env } : process.env;
  const secrets = config.type === "stdio"
    ? [...redactableFields(env), ...secretArgumentValues(config.args ?? [])]
    : [...redactableFields(config.headers ?? {}), ...secretUrlValues(config.url)];
  let transport: Transport | undefined;
  let version: string | undefined;
  let stage: Stage = config.type === "stdio" ? "spawn" : "connect";
  let code: ProbeCode = config.type === "stdio" ? "probeSpawnFailed" : "probeConnectFailed";
  let result: ProbeResult;

  try {
    if (signal.aborted) throw new Error("aborted");
    transport = config.type === "stdio" ? stdioTransport(config, signal, env, secrets) : httpTransport(config, signal, managed);
    stage = "initialize";
    code = "probeInitializeFailed";
    const initialized = await transport.send({
      jsonrpc: "2.0", id: 1, method: "initialize",
      params: { protocolVersion: VERSION, capabilities: {}, clientInfo: { name: "mcp-switchboard", version: PLUGIN_VERSION } },
    });
    if (!isRecord(initialized) || typeof initialized.protocolVersion !== "string") throw new Error("invalidInitialize");
    if (!SUPPORTED_VERSIONS.has(initialized.protocolVersion)) {
      throw new ProbeFailure("unsupported", "probeProtocolUnsupported");
    }
    version = initialized.protocolVersion;
    await transport.send({ jsonrpc: "2.0", method: "notifications/initialized" }, version);
    stage = "list";
    code = "probeListFailed";
    const list = await transport.send({ jsonrpc: "2.0", id: 2, method: "tools/list" }, version);
    if (!isRecord(list) || !Array.isArray(list.tools)) throw new Error("invalidToolsList");
    const redact = redactValues(secrets);
    const summary = (text: string) => redact(text).slice(0, 256);
    const info = isRecord(initialized.serverInfo) ? initialized.serverInfo : {};
    const server = {
      ...(typeof info.name === "string" && { name: summary(info.name) }),
      ...(typeof info.version === "string" && { version: summary(info.version) }),
    };
    const toolNames = list.tools.slice(0, 50)
      .flatMap((tool) => isRecord(tool) && typeof tool.name === "string" ? [summary(tool.name)] : []);
    result = {
      ok: true, ms: elapsed(), protocolVersion: summary(version), toolCount: list.tools.length,
      hasMore: typeof list.nextCursor === "string" && list.nextCursor.length > 0,
      // Managed upstreams may reflect a freshly rotated token in free-form metadata.
      ...(!managed && { server, toolNames }),
    };
  } catch (error) {
    const failure = deadline.aborted ? new ProbeFailure("timeout", "probeTimedOut")
      : parent.aborted ? new ProbeFailure("config", "probeInterrupted")
      : error instanceof ProbeFailure ? error : new ProbeFailure(stage, code);
    result = { ok: false, ms: elapsed(), stage: failure.stage, message: failure.code };
    if (failure.needsLogin) result.needsLogin = true;
    if (failure.status !== undefined) result.status = failure.status;
  } finally {
    await transport?.close(version);
  }
  if (!result.ok) {
    const stderr = transport?.stderrTail?.();
    if (stderr) result.stderrTail = stderr;
  }
  return result;
}
