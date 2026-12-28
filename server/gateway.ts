import { createHmac, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { isOAuthEndpoint, oauthResourceKey } from "../shared/oauth-contracts.ts";
import { isOAuthEntry, type McpServerConfig, type OAuthEntry } from "../shared/switchboard.ts";
import { logComposioFailure, type ComposioManager } from "./composio.ts";
import { isComposioUrl } from "./composio-url.ts";
import type { OAuthManager, ReadSettings } from "./oauth.ts";
import { newSecret, type CredentialStore } from "./store.ts";

const HOST = "127.0.0.1";
const MAX_REQUEST = 5 * 1024 * 1024;
const methods = new Set(["POST", "GET", "DELETE"]);
const forwarded = new Set(["accept", "content-type", "last-event-id"]);
const hopHeaders = new Set([
  "authorization", "cookie", "host", "connection", "keep-alive", "proxy-authenticate",
  "proxy-authorization", "te", "trailer", "transfer-encoding", "upgrade", "content-length",
]);

type GatewayBinding = [kind: "mcp", serverId: string, agentId: string] | [kind: "composio", agentId: string];

function mac(secret: string, binding: GatewayBinding) {
  return createHmac("sha256", Buffer.from(secret, "hex")).update(JSON.stringify(binding)).digest("hex");
}

async function bodyWithinLimit(request: IncomingMessage): Promise<Buffer | undefined> {
  if (Number(request.headers["content-length"] ?? 0) > MAX_REQUEST) return;
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > MAX_REQUEST) return;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, size);
}

function rejectLarge(request: IncomingMessage, response: ServerResponse) {
  response.writeHead(413, { Connection: "close" }).end();
  request.resume();
}

function loginRequired(response: ServerResponse, body: Buffer) {
  let id: string | number | null = null;
  try {
    const value = JSON.parse(body.toString("utf8"))?.id;
    if (typeof value === "string" || typeof value === "number") id = value;
  } catch {
    // GET and DELETE typically have no JSON-RPC id.
  }
  response.writeHead(403, {
    "Content-Type": "application/json", "Cache-Control": "no-store", "X-Switchboard-OAuth-Status": "needs-login",
  }).end(JSON.stringify({
    jsonrpc: "2.0", id, error: { code: -32001, message: "Sign in again in MCP Switchboard settings." },
  }));
}

async function* responseBody(body: NonNullable<Response["body"]>) {
  const reader = body.getReader();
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

function isInitialize(body: Buffer) {
  try {
    const message = JSON.parse(body.toString("utf8"));
    return message?.jsonrpc === "2.0" && message.method === "initialize"
      && (typeof message.id === "string" || typeof message.id === "number");
  } catch {
    return false;
  }
}

async function forwardComposio(composio: ComposioManager, generation: string, method: string, headers: Headers, body: Buffer, signal: AbortSignal) {
  const isCurrent = () => !signal.aborted && generation === composio.generation();
  const send = (record: NonNullable<Awaited<ReturnType<ComposioManager["session"]>>>) => {
    if (!isCurrent()) return;
    if (!isComposioUrl(record.session.mcpUrl) || !composio.canRoute()) throw new Error("gatewayUnavailable");
    const outgoing = new Headers(headers);
    for (const [key, value] of Object.entries(composio.headers(record))) outgoing.set(key, value);
    return fetch(record.session.mcpUrl, {
      method, headers: outgoing, redirect: "error", signal, body: method === "POST" ? body : undefined,
    });
  };
  if (!isCurrent()) return;
  let record = await composio.session(generation);
  if (!record) return;
  let upstream = await send(record);
  if (upstream?.status === 404 && method === "POST" && !headers.has("mcp-session-id") && isInitialize(body)) {
    void upstream.body?.cancel().catch(() => {});
    if (!isCurrent()) return;
    record = await composio.session(generation, record.session.id);
    if (!record) return;
    upstream = await send(record);
  }
  if (!upstream) return;
  if (!isCurrent()) {
    void upstream.body?.cancel().catch(() => {});
    return;
  }
  if (upstream.status === 401) {
    void upstream.body?.cancel().catch(() => {});
    await composio.markInvalid(generation);
    return;
  }
  return upstream;
}

export function createGateway(store: CredentialStore, oauth: OAuthManager, readSettings: ReadSettings, composio?: ComposioManager) {
  let origin: string | undefined;
  let listener: ReturnType<typeof createServer> | undefined;
  let opening: Promise<string> | undefined;
  let closed = false;
  const active = new Map<string, Set<AbortController>>();

  function track(resource: string, abort: AbortController) {
    const requests = active.get(resource) ?? new Set<AbortController>();
    active.set(resource, requests);
    requests.add(abort);
    return () => {
      requests.delete(abort);
      if (requests.size === 0) active.delete(resource);
    };
  }

  async function handle(request: IncomingMessage, response: ServerResponse) {
    const activeOrigin = origin;
    if (!activeOrigin || request.headers.host !== activeOrigin.slice("http://".length)
      || (request.headers.origin !== undefined && request.headers.origin !== activeOrigin)) {
      response.writeHead(403).end();
      return;
    }
    if (!request.url?.startsWith("/") || request.url.startsWith("//")) {
      response.writeHead(404).end();
      return;
    }
    const url = new URL(request.url, activeOrigin);
    const method = request.method ?? "";
    if (/^\/oauth\/callback\/[\da-f]{16}$/.test(url.pathname)) {
      if (method !== "GET") {
        response.writeHead(405, { Allow: "GET" }).end();
        return;
      }
      if (Number(request.headers["content-length"] ?? 0) > 0 || request.headers["transfer-encoding"] !== undefined) {
        response.writeHead(400, { Connection: "close" }).end();
        return;
      }
      const result = await oauth.finish(url.href);
      response.writeHead(result.ok ? 200 : 400, {
        "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store",
        "Referrer-Policy": "no-referrer", "Content-Security-Policy": "default-src 'none'",
      }).end(result.ok ? "Connected. You can close this page and return to Paseo."
        : "Could not finish sign-in. If Paseo runs on another device, paste the full address into MCP Switchboard.");
      return;
    }
    const route = /^\/mcp\/([A-Za-z0-9_-]+)\/([^/]+)$/.exec(url.pathname);
    const router = composio && /^\/composio\/([^/]+)$/.exec(url.pathname);
    if (!route && !router) {
      response.writeHead(404).end();
      return;
    }
    const serverId = route?.[1];
    const agentId = decodeURIComponent(route ? route[2] : router![1]);
    const bearer = /^Bearer ([\da-f]{64})$/i.exec(request.headers.authorization ?? "")?.[1];
    const secret = store.data?.secret;
    const binding: GatewayBinding = serverId ? ["mcp", serverId, agentId] : ["composio", agentId];
    if (!secret || !bearer || !timingSafeEqual(Buffer.from(bearer, "hex"), Buffer.from(mac(secret, binding), "hex"))) {
      response.writeHead(401).end();
      return;
    }
    if (!methods.has(method)) {
      response.writeHead(405, { Allow: "POST, GET, DELETE" }).end();
      return;
    }

    const abort = new AbortController();
    const generation = router && composio?.canRoute() ? composio.generation() : undefined;
    const onClose = () => abort.abort();
    response.once("close", onClose);
    abort.signal.addEventListener("abort", () => response.destroy(), { once: true });
    let untrack = router ? track("composio", abort) : undefined;
    try {
      const values = await readSettings();
      if (abort.signal.aborted) return;
      const entry = values?.servers.find((candidate) => candidate.id === serverId);
      const resource = router && values?.composio?.enabled ? "composio"
        : entry?.enabled && isOAuthEntry(entry) ? oauthResourceKey(entry.config.url) : undefined;
      if (!resource || (!router && !isOAuthEndpoint(resource))) return loginRequired(response, Buffer.alloc(0));
      const body = await bodyWithinLimit(request);
      if (!body) return rejectLarge(request, response);
      // A credential clear can rotate the secret while settings or the body are being read.
      if (secret !== store.data?.secret || abort.signal.aborted) {
        if (!abort.signal.aborted) response.writeHead(401).end();
        return;
      }

      untrack ??= track(resource, abort);

      const headers = new Headers();
      for (const [key, value] of Object.entries(request.headers)) {
        if (typeof value === "string" && (forwarded.has(key) || key.startsWith("mcp-"))) headers.set(key, value);
      }
      for (const [key, value] of Object.entries(entry && isOAuthEntry(entry) ? entry.config.headers ?? {} : {})) {
        if (!hopHeaders.has(key.toLowerCase())) headers.set(key, value);
      }
      const send = (token: string) => {
        headers.set("Authorization", "Bearer " + token);
        return fetch(resource, {
          method, headers, redirect: "error", signal: abort.signal,
          body: method === "POST" ? body : undefined,
        });
      };
      let upstream: Response | undefined;
      if (router && composio) {
        if (generation === undefined) return loginRequired(response, body);
        upstream = await forwardComposio(composio, generation, method, headers, body, abort.signal);
        if (abort.signal.aborted) return;
        if (!upstream) return loginRequired(response, body);
      } else {
        let token = await oauth.getFreshToken(resource);
        if (abort.signal.aborted) return;
        if (!token || !oauth.canRoute(resource) || secret !== store.data?.secret) return loginRequired(response, body);
        upstream = await send(token);
        if (upstream.status === 401) {
          void upstream.body?.cancel().catch(() => {});
          if (abort.signal.aborted) return;
          token = await oauth.getFreshToken(resource, token);
          if (abort.signal.aborted) return;
          if (!token || !oauth.canRoute(resource) || secret !== store.data?.secret) return loginRequired(response, body);
          upstream = await send(token);
          if (abort.signal.aborted) return;
          if (upstream.status === 401 || upstream.status === 403) {
            void upstream.body?.cancel().catch(() => {});
            await oauth.markRejected(resource, token);
            return loginRequired(response, body);
          }
        }
      }
      if (abort.signal.aborted) return;
      response.setHeader("Cache-Control", "no-store");
      for (const [key, value] of upstream.headers) {
        if (key === "content-type" || key.startsWith("mcp-")) response.setHeader(key, value);
      }
      response.writeHead(upstream.status);
      if (upstream.body) await pipeline(Readable.from(responseBody(upstream.body)), response, { signal: abort.signal });
      else response.end();
    } catch (error) {
      if (router && !abort.signal.aborted) logComposioFailure(error);
      throw error;
    } finally {
      untrack?.();
      response.removeListener("close", onClose);
    }
  }

  function bind(port: number) {
    const server = createServer((request, response) => {
      void handle(request, response).catch(() => {
        if (response.destroyed) return;
        if (response.headersSent) response.destroy();
        else response.writeHead(502, { "Cache-Control": "no-store", "X-Switchboard-Gateway-Error": "unreachable" }).end();
      });
    });
    return new Promise<typeof server>((resolve, reject) => {
      server.once("error", reject);
      server.listen(port, HOST, () => {
        server.removeListener("error", reject);
        server.on("error", () => {});
        resolve(server);
      });
    });
  }

  function stopServer(server: NonNullable<typeof listener>) {
    server.close();
    server.closeAllConnections();
  }

  async function open() {
    await store.ready;
    if (closed || !store.data) throw new Error("gatewayUnavailable");
    const savedPort = store.data.gatewayPort;
    let rotated = false;
    const server = await bind(savedPort ?? 0).catch((error: NodeJS.ErrnoException) => {
      if (!savedPort || error.code !== "EADDRINUSE") throw error;
      rotated = true;
      return bind(0);
    });
    try {
      const address = server.address();
      if (!address || typeof address === "string" || closed) throw new Error("gatewayUnavailable");
      const port = address.port;
      if (rotated || port !== savedPort) await store.update((data) => ({
        ...data, gatewayPort: port, secret: rotated ? newSecret() : data.secret,
      }));
      if (closed) throw new Error("gatewayUnavailable");
      listener = server;
      origin = "http://" + HOST + ":" + port;
      return origin;
    } catch (error) {
      stopServer(server);
      throw error;
    }
  }

  return {
    abortRequests(resource?: string) {
      const groups = resource === undefined ? active.values() : [active.get(resource)];
      for (const requests of groups) for (const controller of requests ?? []) controller.abort();
    },
    ensureListening() {
      if (closed) return Promise.reject(new Error("gatewayUnavailable"));
      if (origin) return Promise.resolve(origin);
      opening ??= open().finally(() => { opening = undefined; });
      return opening;
    },
    get port() {
      const address = listener?.address();
      return typeof address === "object" && address ? address.port : undefined;
    },
    resolve(entry: OAuthEntry, agentId: string): McpServerConfig | undefined {
      const secret = store.data?.secret;
      if (!origin || !secret || !oauth.canRoute(oauthResourceKey(entry.config.url))) return;
      return {
        type: "http", url: origin + "/mcp/" + entry.id + "/" + encodeURIComponent(agentId),
        headers: { Authorization: "Bearer " + mac(secret, ["mcp", entry.id, agentId]) },
        ...(entry.config.alwaysLoad !== undefined && { alwaysLoad: entry.config.alwaysLoad }),
      };
    },
    resolveComposio(agentId: string): McpServerConfig | undefined {
      const secret = store.data?.secret;
      if (!origin || !secret || !composio?.canRoute()) return;
      return {
        type: "http", url: origin + "/composio/" + encodeURIComponent(agentId),
        headers: { Authorization: "Bearer " + mac(secret, ["composio", agentId]) },
      };
    },
    close() {
      closed = true;
      origin = undefined;
      if (listener) stopServer(listener);
      listener = undefined;
    },
  };
}
