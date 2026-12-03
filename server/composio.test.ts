import assert from "node:assert/strict";
import { readFile, stat } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { test, type TestContext } from "node:test";
import type { PluginServerContext, PluginSessionOpenRequest } from "@getpaseo/plugin/server";
import type { ZodType } from "zod";
import contribute from "../index.server.ts";
import {
  COMPOSIO_ICON_MAX_PNG_BYTES, composioAccountsRpc, composioConnectedAppsRpc, composioConnectRpc, composioIconRpc, composioKeyRpc, composioLogoutRpc,
  composioRemoveRpc, composioRenameRpc, composioStartRpc, composioStatusRpc, composioToolkitsRpc, composioToolsRpc,
} from "../shared/composio-contracts.ts";
import { exportRpc, prepareTestRpc, testSubscription, type ProbeResult } from "../shared/connection-contracts.ts";
import { credentialsClearRpc, oauthFinishRpc, oauthStartRpc } from "../shared/oauth-contracts.ts";
import { switchboardSettings, type McpServerConfig, type SwitchboardValues } from "../shared/switchboard.ts";
import { nodeAbortSignal } from "./abort-signal.ts";
import { isComposioUrl } from "./composio-url.ts";
import { composioExtendedLogoSamples, composioFixture, composioLogoSamples, composioRasterLogoSamples } from "./fixtures/composio.ts";
import { oauthFixture, oauthHome } from "./fixtures/oauth.ts";

const staticEntry = { name: "static", enabled: true, config: { type: "http", url: "https://example.test" } } as const;
const initial = { servers: [staticEntry], composio: { enabled: true, name: "composio" } };
const baseRequest: PluginSessionOpenRequest = {
  agentId: "test-agent", workspaceId: null, provider: "codex", cwd: "/tmp", reason: "resume", purpose: "interactive",
  title: null, background: false, labels: {}, metadata: {}, tools: [], env: {}, mcpServers: {},
};

function gate() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

function runtime(t: TestContext, home: string) {
  let values = switchboardSettings.schema.parse(initial);
  let beforeSettingsRead: (() => Promise<void>) | undefined;
  type Handler = (input: unknown, context?: { signal: AbortSignal; push: (event: ProbeResult) => Promise<void> }) => unknown;
  type Hook = (input: { request: PluginSessionOpenRequest }) => Promise<{ mcpServers: Record<string, McpServerConfig> } | undefined>;
  const handlers = new Map<string, Handler>();
  let hook: Hook | undefined;
  const previous = process.env.PASEO_HOME;
  process.env.PASEO_HOME = home;
  try {
    const cleanup = contribute({
      registerSettings: () => ({ read: async () => {
        await beforeSettingsRead?.();
        return { status: "ready", values, revision: "saved" };
      } }),
      addHook: (_name: string, callback: Hook) => { hook = callback; return () => {}; },
      handle: (method: { name: string }, handler: Handler) => { handlers.set(method.name, handler); },
    } as unknown as PluginServerContext);
    t.after(cleanup);
  } finally {
    if (previous === undefined) delete process.env.PASEO_HOME;
    else process.env.PASEO_HOME = previous;
  }
  const rpcRaw = (name: string, input: unknown) => handlers.get(name)!(input);
  return {
    setValues(next: Partial<SwitchboardValues>) { values = switchboardSettings.schema.parse(next); },
    beforeSettingsRead(work: () => Promise<void>) { beforeSettingsRead = work; },
    open: (request: Partial<PluginSessionOpenRequest> = {}) => hook!({ request: { ...baseRequest, ...request } }),
    rpcRaw,
    async rpc<T>(contract: { name: string; output: ZodType<T> }, input: unknown) {
      return contract.output.parse(await rpcRaw(contract.name, input));
    },
    async probe(name = values.composio!.name) {
      const { ticket } = prepareTestRpc.output.parse(await handlers.get(prepareTestRpc.name)!({ name, revision: "saved" }));
      const events: ProbeResult[] = [];
      await handlers.get(testSubscription.name)!({ ticket }, {
        signal: new AbortController().signal, push: async (event) => { events.push(testSubscription.event.parse(event)); },
      });
      return events[0];
    },
  };
}

type Runtime = ReturnType<typeof runtime>;
async function gateway(app: Runtime, name = "composio") {
  const config = (await app.open())?.mcpServers[name];
  assert.ok(config?.type === "http");
  return config;
}

function send(config: Awaited<ReturnType<typeof gateway>>, headers: Record<string, string> = {}, method = "tools/list") {
  return fetch(config.url, { method: "POST", headers: { ...config.headers, "Content-Type": "application/json", ...headers },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method }) });
}

test("Composio browser sign-in polls lazily, drops expired or linked login URLs, and stores only the selected profile", async (t) => {
  const fixture = composioFixture(t);
  const { home, file } = await oauthHome(t);
  const app = runtime(t, home);
  assert.deepEqual(await app.rpc(composioStatusRpc, {}), { state: "signedOut" });
  const login = await app.rpc(composioStartRpc, {});
  assert.equal(new URL(login.url).origin, "https://dashboard.composio.dev");
  assert.equal(new URL(login.url).searchParams.get("cliKey"), fixture.secrets.cli);
  assert.equal(login.code, "SAFE42");
  assert.equal(fixture.calls.some(({ path }) => path === "/cli/get-session"), false);
  assert.deepEqual(await app.rpc(composioStatusRpc, {}), { state: "pending", login });
  const clock = t.mock.method(Date, "now", () => login.expiresAt + 1);
  assert.deepEqual(await app.rpc(composioStatusRpc, {}), { state: "invalid" });
  assert.equal(fixture.calls.filter(({ path }) => path === "/cli/get-session").length, 1);
  clock.mock.restore();
  await app.rpc(composioStartRpc, {});
  fixture.state.login = "linked";
  const status = await app.rpc(composioStatusRpc, {});
  assert.deepEqual(status, { state: "connected", mode: "user", account: { email: "test@example.test", org: "Test org" } });
  const persisted = await readFile(file, "utf8");
  assert.equal(JSON.parse(persisted).composio.apiKey, fixture.secrets.user);
  assert.ok(!persisted.includes(fixture.secrets.cli));
  assert.equal((await send(await gateway(app))).status, 200);
  await assert.rejects(app.rpc(composioStartRpc, {}), /^Error: composioUnavailable$/);
});

for (const failure of ["HTTP 503", "a network error"]) {
  test(`Composio browser sign-in stays pending after ${failure} and retries on the next status call`, async (t) => {
    const fixture = composioFixture(t);
    const { home } = await oauthHome(t);
    const app = runtime(t, home);
    const log = t.mock.method(console, "error", () => {});
    const login = await app.rpc(composioStartRpc, {});
    if (failure === "HTTP 503") fixture.state.loginPollStatus = 503;
    else fixture.state.beforeResponse = (path) => {
      if (path === "/cli/get-session") throw new TypeError("fixture network unavailable");
    };
    assert.deepEqual(await app.rpc(composioStatusRpc, {}), { state: "pending", login });
    assert.deepEqual(log.mock.calls.map(({ arguments: args }) => args), [
      [failure === "HTTP 503" ? "[switchboard] composio upstream 503" : "[switchboard] composio network"],
    ]);
    assert.equal(fixture.calls.filter(({ path }) => path === "/cli/get-session").length, 1);
    fixture.state.loginPollStatus = 200;
    fixture.state.beforeResponse = undefined;
    fixture.state.login = "linked";
    const status = await app.rpc(composioStatusRpc, {});
    assert.equal(status.state, "connected");
    assert.equal(fixture.calls.filter(({ path }) => path === "/cli/get-session").length, 2);
    for (const secret of Object.values(fixture.secrets)) assert.ok(!JSON.stringify([status, log.mock.calls]).includes(secret));
  });
}

test("Composio browser sign-in ends on denial or expiration during a status call", async (t) => {
  const fixture = composioFixture(t);
  const { home } = await oauthHome(t);
  const app = runtime(t, home);
  t.mock.method(console, "error", () => {});
  await app.rpc(composioStartRpc, {});
  fixture.state.login = "denied";
  assert.deepEqual(await app.rpc(composioStatusRpc, {}), { state: "invalid" });

  const login = await app.rpc(composioStartRpc, {});
  fixture.state.login = "pending";
  fixture.state.loginPollStatus = 503;
  fixture.state.beforeResponse = (path) => {
    if (path === "/cli/get-session") t.mock.method(Date, "now", () => login.expiresAt);
  };
  assert.deepEqual(await app.rpc(composioStatusRpc, {}), { state: "invalid" });
  assert.ok(!fixture.calls.some(({ path }) => path === "/api_key_revocation"));
});

test("Composio rejects invalid project keys and unsafe session URLs while retaining static injection", async (t) => {
  const fixture = composioFixture(t);
  const { home, file } = await oauthHome(t);
  const app = runtime(t, home);
  const log = t.mock.method(console, "error", () => {});
  await assert.rejects(app.rpc(composioKeyRpc, { apiKey: "uak_should_not_be_accepted" }), /^Error: composioUnavailable$/);
  assert.equal(fixture.calls.length, 0);
  fixture.state.invalidKey = true;
  await assert.rejects(app.rpc(composioKeyRpc, { apiKey: fixture.secrets.project }), /^Error: composioUnavailable$/);
  fixture.state.invalidKey = false;
  for (const url of ["http://tool-router.composio.dev/mcp", "https://composio.dev.evil.test/mcp", "https://key@tool-router.composio.dev/mcp"]) {
    fixture.state.invalidUrl = url;
    await assert.rejects(app.rpc(composioKeyRpc, { apiKey: fixture.secrets.project }), /^Error: composioUnavailable$/);
  }
  const result = await app.open();
  assert.deepEqual(result?.mcpServers, { static: staticEntry.config });
  const config = JSON.parse(await readFile(file, "utf8"));
  assert.equal(config.composio, undefined);
  assert.equal(config.composioUserId, undefined);
  assert.ok(log.mock.calls.every(({ arguments: args }) => /^\[switchboard\] composio (protocol|relogin 401)$/.test(String(args[0]))));
  assert.ok(!JSON.stringify(log.mock.calls).includes(fixture.secrets.project));
});

test("Composio deletes a created session when its response omits mcp", async (t) => {
  const fixture = composioFixture(t);
  const { home } = await oauthHome(t);
  const app = runtime(t, home);
  const log = t.mock.method(console, "error", () => {});
  fixture.state.omitSessionMcp = true;
  await assert.rejects(app.rpc(composioKeyRpc, { apiKey: fixture.secrets.project }), /^Error: composioUnavailable$/);
  assert.deepEqual(fixture.calls.map(({ method, path }) => [method, path]), [
    ["POST", "/tool_router/session"], ["DELETE", "/tool_router/session/1"],
  ]);
  assert.ok(!JSON.stringify(log.mock.calls).includes(fixture.secrets.project));
});

test("isComposioUrl rejects empty and non-empty fragments", () => {
  const url = "https://tool-router.composio.dev/mcp";
  assert.equal(isComposioUrl(url), true);
  assert.equal(isComposioUrl(url + "%23"), true);
  assert.equal(isComposioUrl(url + "#fragment"), false);
  assert.equal(isComposioUrl(url + "#"), false);
});

test("Composio gateway guards the route, retries only initialize without a session, and provides a secret-free probe", async (t) => {
  const fixture = composioFixture(t);
  const { home } = await oauthHome(t);
  const app = runtime(t, home);
  assert.equal((await app.probe()).message, "probeComposioLogin");
  await app.rpc(composioKeyRpc, { apiKey: fixture.secrets.project });
  const session = fixture.calls.find(({ path }) => path === "/tool_router/session");
  assert.deepEqual((session?.body as { manage_connections: object }).manage_connections, { enable: true, enable_connection_removal: false });
  const config = await gateway(app);
  assert.equal(new URL(config.url).pathname, "/composio/test-agent");
  assert.equal(JSON.stringify(config).includes(fixture.secrets.project), false);
  assert.equal((await fetch(config.url)).status, 401);
  assert.equal((await fetch(config.url, { headers: { ...config.headers, Origin: "https://evil.test" } })).status, 403);
  fixture.state.missing.add(1);
  assert.equal((await send(config, { "Mcp-Session-Id": "prior" }, "initialize")).status, 404);
  assert.equal((await send(config)).status, 404);
  assert.equal((await send(config, {}, "tools/call")).status, 404);
  assert.equal((await fetch(config.url, { headers: config.headers })).status, 404);
  assert.equal(fixture.state.sessions, 1);
  const result = await send(config, { Authorization: config.headers!.Authorization, Cookie: "discard" }, "initialize");
  assert.equal(result.status, 200);
  assert.equal(result.headers.has("www-authenticate"), false);
  assert.equal(result.headers.has("x-upstream-private"), false);
  assert.equal(fixture.state.sessions, 2);
  assert.equal(fixture.calls.at(-1)?.headers.get("x-api-key"), fixture.secrets.project);
  assert.equal(fixture.calls.at(-1)?.headers.has("authorization"), false);
  assert.equal(fixture.calls.at(-1)?.headers.has("cookie"), false);
  const probe = await app.probe();
  assert.equal(probe.ok, true);
  assert.equal(probe.toolCount, 1);
  assert.ok(!JSON.stringify(probe).includes(fixture.secrets.provider));
  assert.equal(await app.open({ purpose: "history" }), undefined);
  assert.equal(await app.open({ labels: { "paseo-bots.bot": "bot" } }), undefined);
  assert.equal(await app.open({ provider: "unselected" }), undefined);
  app.setValues({ ...initial, composio: { ...initial.composio, enabled: false } });
  assert.equal((await send(config)).status, 403);
  assert.equal((await app.probe()).message, "probeComposioDisabled");
});

test("Composio streams past 120 seconds and 16 MiB until the client disconnects", { timeout: 5000 }, async (t) => {
  const fixture = composioFixture(t);
  const { home } = await oauthHome(t);
  const app = runtime(t, home);
  await app.rpc(composioKeyRpc, { apiKey: fixture.secrets.project });
  const config = await gateway(app);
  const deadlines: { milliseconds: number; controller: AbortController }[] = [];
  t.mock.method(nodeAbortSignal, "timeout", (milliseconds: number) => {
    const controller = new AbortController();
    deadlines.push({ milliseconds, controller });
    return controller.signal;
  });
  const client = new AbortController();
  let upstream!: AbortSignal;
  let stream!: ReadableStreamDefaultController<Uint8Array>;
  let upstreamClosed!: () => void;
  const closed = new Promise<void>((resolve) => { upstreamClosed = resolve; });
  const fixtureFetch = fetch;
  const mock = t.mock.method(globalThis, "fetch", async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    if (String(input) !== fixture.mcpUrl(1)) return fixtureFetch(input, init);
    assert.ok(init?.signal);
    upstream = init.signal;
    const body = new ReadableStream<Uint8Array>({ start(controller) {
      stream = controller;
      controller.enqueue(new TextEncoder().encode(": connected\n\n"));
      upstream.addEventListener("abort", () => {
        upstreamClosed();
        controller.error(new Error("fixture upstream aborted"));
      }, { once: true });
    } });
    return new Response(body as unknown as ConstructorParameters<typeof Response>[0], {
      headers: { "Content-Type": "text/event-stream" },
    });
  });
  try {
    const response = await fetch(config.url, { headers: config.headers, signal: client.signal });
    const reader = response.body!.getReader();
    assert.match(new TextDecoder().decode((await reader.read()).value), /connected/);
    for (const deadline of deadlines) if (deadline.milliseconds <= 121_000) deadline.controller.abort();
    assert.equal(upstream.aborted, false);
    const size = 17 * 1024 * 1024;
    stream.enqueue(new Uint8Array(size).fill(65));
    let delivered = 0;
    while (delivered < size) {
      const { done, value } = await reader.read();
      assert.equal(done, false);
      delivered += value!.byteLength;
    }
    assert.equal(delivered, size);
    client.abort();
    await closed;
  } finally {
    client.abort();
    mock.mock.restore();
  }
});

test("Composio logout aborts streams, retires the session before requesting revocation, and retries one 500", async (t) => {
  const fixture = composioFixture(t);
  const { home, file } = await oauthHome(t);
  const app = runtime(t, home);
  await app.rpc(composioStartRpc, {});
  fixture.state.login = "linked";
  assert.equal((await app.rpc(composioStatusRpc, {})).state, "connected");
  const config = await gateway(app);
  fixture.state.stream = true;
  const stream = await fetch(config.url, { headers: config.headers });
  assert.equal(stream.status, 200);
  const reader = stream.body?.getReader();
  assert.ok((await reader?.read())?.value);
  fixture.state.revokeStatus = 500;
  const before = fixture.calls.length;
  assert.deepEqual(await app.rpc(composioLogoutRpc, {}), { ok: true, revocationRequested: true });
  assert.deepEqual(fixture.calls.slice(before).map(({ path, method }) => [method, path]), [
    ["DELETE", "/tool_router/session/1"], ["POST", "/api_key_revocation"], ["POST", "/api_key_revocation"],
  ]);
  assert.equal(fixture.state.closed, true);
  await assert.rejects(reader!.read());
  assert.equal((await send(config)).status, 403);
  assert.equal(JSON.parse(await readFile(file, "utf8")).composio, undefined);
});

test("Composio project logout preserves the user namespace and clear removes it without revoking the project key", async (t) => {
  const fixture = composioFixture(t);
  const { home, file } = await oauthHome(t);
  const app = runtime(t, home);
  await app.rpc(composioKeyRpc, { apiKey: fixture.secrets.project });
  const config = await gateway(app);
  const first = JSON.parse(await readFile(file, "utf8"));
  assert.match(first.composioUserId, /^switchboard_/);
  assert.deepEqual(await app.rpc(composioLogoutRpc, {}), { ok: true, revocationRequested: false });
  assert.equal(JSON.parse(await readFile(file, "utf8")).composioUserId, first.composioUserId);
  await app.rpc(composioKeyRpc, { apiKey: fixture.secrets.project });
  assert.equal(JSON.parse(await readFile(file, "utf8")).composio.userId, first.composioUserId);
  assert.equal((await app.rpc(composioAccountsRpc, { slug: "gmail" })).accounts[0]?.id, "account-fixture");
  assert.ok(fixture.calls.filter(({ path }) => path === "/connected_accounts").every(({ params }) => params.get("user_ids") === first.composioUserId));
  fixture.state.stream = true;
  const response = await fetch(config.url, { headers: config.headers });
  const reader = response.body!.getReader();
  assert.ok((await reader.read()).value);
  await app.rpc(credentialsClearRpc, {});
  assert.equal(fixture.state.closed, true);
  await assert.rejects(reader.read());
  assert.equal(fixture.calls.filter(({ path }) => path === "/api_key_revocation").length, 0);
  await assert.rejects(stat(file), { code: "ENOENT" });
  assert.equal((await send(config)).status, 401);
  await app.rpc(composioKeyRpc, { apiKey: fixture.secrets.project });
  const after = JSON.parse(await readFile(file, "utf8"));
  assert.notEqual(after.composioUserId, first.composioUserId);
});

test("Composio gateway cancels a pending upload at logout", { timeout: 5000 }, async (t) => {
  const fixture = composioFixture(t);
  const { home } = await oauthHome(t);
  const app = runtime(t, home);
  await app.rpc(composioKeyRpc, { apiKey: fixture.secrets.project });
  const config = await gateway(app);
  const entered = gate();
  app.beforeSettingsRead(async () => { entered.resolve(); });
  const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize" });
  const client = httpRequest(config.url, {
    method: "POST", headers: { ...config.headers, "Content-Length": Buffer.byteLength(body) },
  });
  t.after(() => { client.destroy(); });
  const outcome = new Promise<number | string | undefined>((resolve) => {
    client.once("response", (response) => { response.resume(); resolve(response.statusCode); });
    client.once("error", (error: NodeJS.ErrnoException) => resolve(error.code));
  });
  client.flushHeaders();
  await entered.promise;
  await app.rpc(composioLogoutRpc, {});
  client.end(body);
  assert.equal(await outcome, "ECONNRESET");
  assert.ok(!fixture.calls.some(({ path }) => path.includes("fixture-private-session")));
});

test("Composio account RPCs discard responses parsed after logout", { timeout: 5000 }, async (t) => {
  const fixture = composioFixture(t);
  const { home } = await oauthHome(t);
  const app = runtime(t, home);
  const visible: unknown[] = [];
  for (const run of [
    () => app.rpc(composioAccountsRpc, { slug: "gmail" }),
    () => app.rpc(composioConnectedAppsRpc, {}),
    () => app.rpc(composioConnectRpc, { slug: "gmail" }),
    () => app.rpc(composioRemoveRpc, { slug: "gmail", accountId: "account-fixture" }),
    () => app.rpc(composioRenameRpc, { slug: "gmail", accountId: "account-fixture", alias: "new" }),
  ]) {
    await app.rpc(composioKeyRpc, { apiKey: fixture.secrets.project });
    const entered = gate();
    const resume = gate();
    const original = Response.prototype.json;
    const hold = t.mock.method(Response.prototype, "json", async function (this: Response) {
      const body = await original.call(this);
      if (body.items || body.redirect_url) {
        entered.resolve();
        await resume.promise;
      }
      return body;
    });
    const result = run();
    const checked = assert.rejects(result, (error: Error) => {
      visible.push(error.message);
      return error.message === "composioUnavailable";
    });
    void checked.catch(() => {});
    try {
      await entered.promise;
      await app.rpc(composioLogoutRpc, {});
      resume.resolve();
      await checked;
    } finally {
      resume.resolve();
      hold.mock.restore();
    }
  }
  assert.ok(!fixture.calls.some(({ path }) => path.startsWith("/connected_accounts/")));
  assert.ok(!JSON.stringify(visible).includes(fixture.secrets.project));
});

test("Composio writes a distinct login generation when the same project key is used again", async (t) => {
  const fixture = composioFixture(t);
  const { home, file } = await oauthHome(t);
  const app = runtime(t, home);
  await app.rpc(composioKeyRpc, { apiKey: fixture.secrets.project });
  const first = JSON.parse(await readFile(file, "utf8")).composio.generation;
  await app.rpc(credentialsClearRpc, {});
  await app.rpc(composioKeyRpc, { apiKey: fixture.secrets.project });
  const second = JSON.parse(await readFile(file, "utf8")).composio.generation;
  assert.equal(typeof first, "string");
  assert.equal(typeof second, "string");
  assert.notEqual(first, second);
});

test("Composio re-login closes old streams before deleting the old session and revoking its user key", async (t) => {
  const fixture = composioFixture(t);
  const { home } = await oauthHome(t);
  const app = runtime(t, home);
  await app.rpc(composioStartRpc, {});
  fixture.state.login = "linked";
  assert.equal((await app.rpc(composioStatusRpc, {})).state, "connected");
  const config = await gateway(app);
  fixture.state.stream = true;
  const response = await fetch(config.url, { headers: config.headers });
  const reader = response.body!.getReader();
  assert.ok((await reader.read()).value);
  const log = t.mock.method(console, "error", () => {});
  fixture.state.invalidKey = true;
  await assert.rejects(app.rpc(composioToolkitsRpc, { search: "" }), /^Error: composioUnavailable$/);
  fixture.state.invalidKey = false;
  fixture.state.beforeResponse = (path, method) => {
    if (method === "DELETE" && path === "/tool_router/session/1") assert.equal(fixture.state.closed, true);
  };
  try {
    const before = fixture.calls.length;
    await app.rpc(composioKeyRpc, { apiKey: fixture.secrets.project });
    assert.deepEqual(fixture.calls.slice(before).map(({ path, method }) => [method, path]), [
      ["POST", "/tool_router/session"], ["DELETE", "/tool_router/session/1"], ["POST", "/api_key_revocation"],
    ]);
    assert.equal(fixture.state.closed, true);
    await assert.rejects(reader.read());
    assert.ok(!JSON.stringify(log.mock.calls).includes(fixture.secrets.user));
  } finally {
    await reader.cancel().catch(() => {});
  }
});

test("Composio cleans up a user key and a session created before browser login expires", async (t) => {
  const fixture = composioFixture(t);
  const { home } = await oauthHome(t);
  const app = runtime(t, home);
  const log = t.mock.method(console, "error", () => {});
  const login = await app.rpc(composioStartRpc, {});
  fixture.state.login = "linked";
  fixture.state.beforeResponse = (path) => {
    if (path === "/tool_router/session") t.mock.method(Date, "now", () => login.expiresAt + 1);
  };
  const status = await app.rpc(composioStatusRpc, {});
  assert.deepEqual(status, { state: "invalid" });
  assert.deepEqual(fixture.calls.slice(-3).map(({ path, method }) => [method, path]), [
    ["POST", "/tool_router/session"], ["DELETE", "/tool_router/session/1"], ["POST", "/api_key_revocation"],
  ]);
  for (const value of [...Object.values(fixture.secrets), fixture.mcpUrl(1)]) {
    assert.ok(!JSON.stringify([status, log.mock.calls]).includes(value));
  }
});

test("Composio revokes a newly issued key when profile lookup fails", async (t) => {
  const fixture = composioFixture(t);
  const { home } = await oauthHome(t);
  const app = runtime(t, home);
  const log = t.mock.method(console, "error", () => {});
  await app.rpc(composioStartRpc, {});
  fixture.state.login = "linked";
  fixture.state.invalidKey = true;
  const status = await app.rpc(composioStatusRpc, {});
  assert.deepEqual(status, { state: "invalid" });
  assert.equal(fixture.calls.at(-1)?.path, "/api_key_revocation");
  assert.ok(!JSON.stringify([status, log.mock.calls]).includes(fixture.secrets.user));
});

test("Composio deletes an uncommitted rebuilt session when credentials are cleared", { timeout: 5000 }, async (t) => {
  const fixture = composioFixture(t);
  const { home } = await oauthHome(t);
  const app = runtime(t, home);
  const log = t.mock.method(console, "error", () => {});
  await app.rpc(composioKeyRpc, { apiKey: fixture.secrets.project });
  fixture.state.missing.add(1);
  const entered = gate();
  const resume = gate();
  fixture.state.beforeResponse = async (path) => {
    if (path !== "/tool_router/session") return;
    entered.resolve();
    await resume.promise;
  };
  const connect = assert.rejects(app.rpc(composioConnectRpc, { slug: "gmail" }), /^Error: composioUnavailable$/);
  await entered.promise;
  const cleared = app.rpc(credentialsClearRpc, {});
  resume.resolve();
  await Promise.all([connect, cleared]);
  assert.deepEqual(fixture.calls.filter(({ method }) => method === "DELETE").map(({ path }) => path),
    ["/tool_router/session/2", "/tool_router/session/1"]);
  assert.ok(!fixture.calls.some(({ path }) => path === "/api_key_revocation"));
  assert.ok(!JSON.stringify(log.mock.calls).includes(fixture.secrets.project));
});

test("Composio compares canonical authorization and session URLs before returning a link", async (t) => {
  const fixture = composioFixture(t);
  const { home } = await oauthHome(t);
  const app = runtime(t, home);
  const log = t.mock.method(console, "error", () => {});
  fixture.state.invalidUrl = fixture.mcpUrl(1).replace("https://tool-router.composio.dev", "HTTPS://TOOL-ROUTER.COMPOSIO.DEV:443");
  await app.rpc(composioKeyRpc, { apiKey: fixture.secrets.project });
  fixture.state.authorization = fixture.authorization.replace("https://", "HTTPS://");
  assert.equal((await app.rpc(composioConnectRpc, { slug: "gmail" })).url, fixture.authorization);
  fixture.state.authorization = fixture.mcpUrl(1);
  await assert.rejects(app.rpc(composioConnectRpc, { slug: "gmail" }), /^Error: composioUnavailable$/);
  assert.ok(!JSON.stringify(log.mock.calls).includes(fixture.mcpUrl(1)));
});

test("Composio tools report a further page without exposing the cursor", async (t) => {
  const fixture = composioFixture(t);
  const { home } = await oauthHome(t);
  const app = runtime(t, home);
  await app.rpc(composioKeyRpc, { apiKey: fixture.secrets.project });
  const complete = await app.rpc(composioToolsRpc, { slug: "gmail" });
  fixture.state.toolsCursor = fixture.secrets.provider;
  const partial = await app.rpc(composioToolsRpc, { slug: "gmail" });
  assert.deepEqual(complete, { tools: [{ slug: "GMAIL_SEND", name: "Send", description: undefined }], hasMore: false });
  assert.deepEqual(partial, { ...complete, hasMore: true });
  assert.ok(!JSON.stringify(partial).includes(fixture.secrets.provider));
  assert.equal(fixture.calls.filter(({ path }) => path === "/tools").length, 2);
});

test("Composio loads the first page of a large toolkit and reports more tools", async (t) => {
  const fixture = composioFixture(t);
  const { home } = await oauthHome(t);
  const app = runtime(t, home);
  const log = t.mock.method(console, "error", () => {});
  await app.rpc(composioKeyRpc, { apiKey: fixture.secrets.project });
  const result = await app.rpc(composioToolsRpc, { slug: "github" });
  assert.equal(result.tools.length, 50);
  assert.equal(result.tools[0]?.slug, "GITHUB_TOOL_1");
  assert.equal(result.hasMore, true);
  assert.equal(fixture.calls.filter(({ path }) => path === "/tools").length, 1);
  assert.equal(log.mock.callCount(), 0);
  for (const value of Object.values(fixture.secrets)) assert.ok(!JSON.stringify(result).includes(value));
});

test("Composio caps account pages and rows, and verifies ownership before mutations", async (t) => {
  const fixture = composioFixture(t);
  const { home } = await oauthHome(t);
  const app = runtime(t, home);
  const log = t.mock.method(console, "error", () => {});
  const target = { id: "account-fixture", toolkit: { slug: "gmail" }, status: "ACTIVE" };
  await app.rpc(composioKeyRpc, { apiKey: fixture.secrets.project });
  const pageCount = () => fixture.calls.filter(({ path }) => path === "/connected_accounts").length;
  fixture.state.accountsPage = (cursor) => {
    const page = Number(cursor) + 1;
    return { items: [page === 1 ? target : {}], next_cursor: page <= 20 ? String(page) : undefined };
  };
  const listed = await app.rpc(composioAccountsRpc, { slug: "gmail" });
  assert.deepEqual(listed.accounts.map(({ id }) => id), [target.id]);
  assert.equal(listed.incomplete, true);
  assert.equal(pageCount(), 20);
  assert.deepEqual(await app.rpc(composioRenameRpc, { slug: "gmail", accountId: target.id, alias: "new" }), { ok: true });
  assert.equal(pageCount(), 21);
  fixture.state.accountsPage = (cursor) => cursor
    ? { items: [target] } : { items: Array(1000).fill({ toolkit: { slug: "other" } }), next_cursor: "next" };
  await assert.rejects(app.rpc(composioRemoveRpc, { slug: "gmail", accountId: target.id }), /^Error: composioUnavailable$/);
  assert.equal(pageCount(), 22);
  assert.ok(!fixture.calls.some(({ method }) => method === "DELETE"));
  assert.ok(!JSON.stringify([listed, log.mock.calls]).includes(fixture.secrets.project));
});

test("Composio connected apps count only ACTIVE accounts, sort by name, and return only public fields", async (t) => {
  const fixture = composioFixture(t);
  const { home } = await oauthHome(t);
  const app = runtime(t, home);
  const log = t.mock.method(console, "error", () => {});
  await app.rpc(composioStartRpc, {});
  fixture.state.login = "linked";
  assert.equal((await app.rpc(composioStatusRpc, {})).state, "connected");
  fixture.state.toolkitNames.set("gmail", "A Mail");
  const active = (slug: string) => ({
    toolkit: { slug }, status: "ACTIVE", alias: fixture.secrets.cli,
    data: { access_token: fixture.secrets.provider },
    state: { val: { refresh_token: fixture.secrets.user } },
  });
  fixture.state.accountsPage = (cursor) => cursor === "second"
    ? { items: [active("gmail"), active("missing")] }
    : {
      items: [
        active("github"), active("gmail"), active("../not-a-slug"),
        { ...active("gmail"), status: "PENDING" }, { ...active("failed-app"), status: "FAILED" },
      ],
      next_cursor: "second",
    };
  const result = await app.rpcRaw("switchboard.composio.connected-apps", {});
  assert.deepEqual(result, {
    items: [
      { slug: "gmail", name: "A Mail", accounts: 2 },
      { slug: "github", name: "GitHub", accounts: 1 },
      { slug: "missing", name: "missing", accounts: 1 },
    ],
    incomplete: false,
  });
  const pages = fixture.calls.filter(({ path }) => path === "/connected_accounts");
  assert.deepEqual(pages.map(({ method, params }) => [method, Object.fromEntries(params)]), [
    ["GET", { limit: "50", user_ids: "consumer-fixture" }],
    ["GET", { limit: "50", user_ids: "consumer-fixture", cursor: "second" }],
  ]);
  assert.deepEqual(await app.rpc(composioConnectedAppsRpc, {}), result);
  const details = fixture.calls.filter(({ path }) => path.startsWith("/toolkits/"));
  assert.deepEqual(details.map(({ method, path }) => [method, path]), [
    ["GET", "/toolkits/github"], ["GET", "/toolkits/gmail"], ["GET", "/toolkits/missing"], ["GET", "/toolkits/missing"],
  ]);
  assert.equal(fixture.logoCalls.length, 0);
  assert.equal(log.mock.callCount(), 0);
  const visible = JSON.stringify([result, log.mock.calls]);
  for (const value of [...Object.values(fixture.secrets), fixture.mcpUrl(1)]) assert.ok(!visible.includes(value));
});

test("Composio connected apps report incomplete at the account page and row limits", async (t) => {
  const fixture = composioFixture(t);
  const { home } = await oauthHome(t);
  const app = runtime(t, home);
  await app.rpc(composioKeyRpc, { apiKey: fixture.secrets.project });
  const active = { toolkit: { slug: "gmail" }, status: "ACTIVE" };
  const pages = () => fixture.calls.filter(({ path }) => path === "/connected_accounts").length;
  fixture.state.accountsPage = (cursor) => ({ items: [active], next_cursor: String(Number(cursor) + 1) });
  const pageLimited = await app.rpc(composioConnectedAppsRpc, {});
  assert.equal(pages(), 20);
  assert.deepEqual(pageLimited.items.map(({ accounts }) => accounts), [20]);
  assert.equal(pageLimited.incomplete, true);

  fixture.state.accountsPage = () => ({ items: Array(1001).fill(active) });
  const rowLimited = await app.rpc(composioConnectedAppsRpc, {});
  assert.equal(pages(), 21);
  assert.deepEqual(rowLimited.items.map(({ accounts }) => accounts), [1000]);
  assert.equal(rowLimited.incomplete, true);

  fixture.state.accountsPage = () => ({ items: Array(1000).fill(active) });
  const complete = await app.rpc(composioConnectedAppsRpc, {});
  assert.equal(pages(), 22);
  assert.deepEqual(complete, { ...rowLimited, incomplete: false });
});

test("Composio connected apps reject signed-out and invalid sessions like accounts", async (t) => {
  const fixture = composioFixture(t);
  const { home } = await oauthHome(t);
  const app = runtime(t, home);
  const log = t.mock.method(console, "error", () => {});
  const error = { message: "composioUnavailable" };
  await assert.rejects(app.rpc(composioAccountsRpc, { slug: "gmail" }), error);
  await assert.rejects(app.rpc(composioConnectedAppsRpc, {}), error);
  assert.equal(fixture.calls.length, 0);

  await app.rpc(composioKeyRpc, { apiKey: fixture.secrets.project });
  fixture.state.beforeResponse = (path) => {
    if (path === "/toolkits/gmail") fixture.state.invalidKey = true;
  };
  await assert.rejects(app.rpc(composioConnectedAppsRpc, {}), error);
  assert.equal((await app.rpc(composioStatusRpc, {})).state, "invalid");
  await assert.rejects(app.rpc(composioAccountsRpc, { slug: "gmail" }), error);
  await assert.rejects(app.rpc(composioConnectedAppsRpc, {}), error);
  assert.deepEqual(log.mock.calls.map(({ arguments: args }) => args), [
    ["[switchboard] composio relogin"], ["[switchboard] composio relogin"],
    ["[switchboard] composio relogin 401"], ["[switchboard] composio relogin"], ["[switchboard] composio relogin"],
  ]);
});

test("Composio connected apps discard toolkit details from a previous login", { timeout: 5000 }, async (t) => {
  const fixture = composioFixture(t);
  const { home } = await oauthHome(t);
  const app = runtime(t, home);
  await app.rpc(composioKeyRpc, { apiKey: fixture.secrets.project });
  const entered = gate();
  const resume = gate();
  const original = Response.prototype.json;
  const hold = t.mock.method(Response.prototype, "json", async function (this: Response) {
    const body = await original.call(this);
    if (body.name === "Before logout") {
      entered.resolve();
      await resume.promise;
    }
    return body;
  });
  fixture.state.toolkitNames.set("gmail", "Before logout");
  const checked = assert.rejects(app.rpc(composioConnectedAppsRpc, {}), { message: "composioUnavailable" });
  void checked.catch(() => {});
  try {
    await entered.promise;
    await app.rpc(composioLogoutRpc, {});
    await app.rpc(composioKeyRpc, { apiKey: fixture.secrets.project });
    resume.resolve();
    await checked;
  } finally {
    resume.resolve();
    hold.mock.restore();
  }
  fixture.state.toolkitNames.set("gmail", "After login");
  const result = await app.rpc(composioConnectedAppsRpc, {});
  assert.deepEqual(result.items.map(({ name }) => name), ["After login"]);
});

test("Composio loads the app catalog without a search term after browser sign-in", async (t) => {
  const fixture = composioFixture(t);
  const { home } = await oauthHome(t);
  const app = runtime(t, home);
  const log = t.mock.method(console, "error", () => {});
  await app.rpc(composioStartRpc, {});
  fixture.state.login = "linked";
  assert.equal((await app.rpc(composioStatusRpc, {})).state, "connected");
  for (const search of ["", " \t "]) {
    const page = await app.rpc(composioToolkitsRpc, { search });
    assert.equal(page.items[0]?.slug, "gmail");
    assert.equal(page.cursor, "page-two");
    assert.equal(fixture.calls.at(-1)?.params.has("search"), false);
    for (const value of [...Object.values(fixture.secrets), fixture.mcpUrl(1)]) {
      assert.ok(!JSON.stringify(page).includes(value));
    }
  }
  assert.equal(log.mock.callCount(), 0);
});

test("Composio lists apps without requesting any logos", { timeout: 5000 }, async (t) => {
  const fixture = composioFixture(t);
  const { home } = await oauthHome(t);
  const app = runtime(t, home);
  await app.rpc(composioKeyRpc, { apiKey: fixture.secrets.project });

  const catalog = await app.rpcRaw(composioToolkitsRpc.name, { search: "" }) as { items: object[] };
  const connected = await app.rpcRaw(composioConnectedAppsRpc.name, {}) as { items: object[] };
  assert.ok(catalog.items.length > 0 && connected.items.length > 0);
  assert.ok([...catalog.items, ...connected.items].every((item) => !("icon" in item)));
  assert.equal(fixture.logoCalls.length, 0);
});

const pngSignature = "89504e470d0a1a0a";
const svgResponse = (svg: string) => new Response(svg, { headers: { "Content-Type": "image/svg+xml; charset=utf-8" } });
const svgDocument = (body: string) => '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 12 12">' +
  body + "</svg>";
const svgDrawing = '<rect width="12" height="12" fill="#c12420"/>';

function assertPng(result: { png?: string }, slug: string, secrets: string[]) {
  assert.deepEqual(Object.keys(result), ["png"], slug);
  assert.ok(result.png, slug);
  const bytes = Buffer.from(result.png, "base64");
  assert.equal(bytes.subarray(0, 8).toString("hex"), pngSignature, slug);
  assert.equal(bytes.toString("ascii", 12, 16), "IHDR", slug);
  assert.equal(bytes.readUInt32BE(16), 96, slug);
  assert.ok(bytes.readUInt32BE(20) <= 1024, slug);
  assert.ok(bytes.length <= COMPOSIO_ICON_MAX_PNG_BYTES, slug);
  const visible = JSON.stringify(result) + bytes.toString("latin1");
  assert.doesNotMatch(visible, /<svg|script|role|example\.test/i, slug);
  for (const secret of secrets) assert.equal(visible.includes(secret), false, slug);
}

test("Composio icon RPC fetches a public PNG without login or credentials and reuses its cache", { timeout: 5000 }, async (t) => {
  const fixture = composioFixture(t);
  const { home } = await oauthHome(t);
  const app = runtime(t, home);
  const log = t.mock.method(console, "error", () => {});
  assert.equal((await app.rpc(composioStatusRpc, {})).state, "signedOut");
  const icon = await app.rpc(composioIconRpc, { slug: "gmail" });
  assertPng(icon, "gmail", [...Object.values(fixture.secrets), fixture.mcpUrl(1)]);
  assert.deepEqual(await app.rpc(composioIconRpc, { slug: "gmail" }), icon);
  assert.deepEqual(fixture.logoCalls.map(({ url, headers, credentials }) => [url, [...headers], credentials]), [
    ["https://logos.composio.dev/api/gmail", [], "omit"],
  ]);
  assert.equal(fixture.calls.length, 0);
  assert.equal(log.mock.callCount(), 0);
});

test("Composio icon RPC validates slugs and the PNG Base64 contract", { timeout: 5000 }, async (t) => {
  const fixture = composioFixture(t);
  const { home } = await oauthHome(t);
  const app = runtime(t, home);
  for (const slug of ["", "../gmail", "gmail?x", "Gmail", "x".repeat(129)]) {
    assert.equal(composioIconRpc.input.safeParse({ slug }).success, false, slug);
    assert.deepEqual(await app.rpcRaw(composioIconRpc.name, { slug }), {});
  }
  assert.equal(composioIconRpc.input.safeParse({ slug: "a-b_1" }).success, true);
  for (const png of ["", "<svg/>", "a===", "AAAA".repeat(Math.ceil(COMPOSIO_ICON_MAX_PNG_BYTES / 3) + 1)]) {
    assert.equal(composioIconRpc.output.safeParse({ png }).success, false);
  }
  assert.equal(fixture.logoCalls.length, 0);
});

test("Composio bounds the rendered height of fractional SVG dimensions", { timeout: 5000 }, async (t) => {
  const fixture = composioFixture(t);
  const { home } = await oauthHome(t);
  const app = runtime(t, home);
  fixture.state.logoResponse = (slug) => {
    const dimensions = slug === "within-limit" ? 'width="96.4" height="1018.4"' : 'width="95.6" height="1023.6"';
    return svgResponse('<svg xmlns="http://www.w3.org/2000/svg" ' + dimensions +
      '><rect width="100%" height="100%"/></svg>');
  };

  const withinLimit = await app.rpc(composioIconRpc, { slug: "within-limit" });
  assertPng(withinLimit, "within-limit", Object.values(fixture.secrets));
  const overflow = await app.rpc(composioIconRpc, { slug: "over-limit" });
  assert.equal(overflow.png && Buffer.from(overflow.png, "base64").readUInt32BE(20), undefined,
    "the overflowing SVG should return no PNG");
});

test("Composio icon RPC handles invalid responses and retries cached failures after 30 seconds", { timeout: 5000 }, async (t) => {
  const fixture = composioFixture(t);
  const { home } = await oauthHome(t);
  const app = runtime(t, home);
  const log = t.mock.method(console, "error", () => {});
  let oversizedCancelled = false;
  const noisySvg = '<svg xmlns="http://www.w3.org/2000/svg" width="96" height="300">' +
    '<defs><filter id="noise" x="0" y="0" width="1" height="1">' +
    '<feTurbulence type="fractalNoise" baseFrequency=".6" numOctaves="2"/></filter></defs>' +
    '<rect width="96" height="300" filter="url(#noise)"/></svg>';
  const responses = new Map<string, () => Response>([
    ["oversized", () => {
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          const chunk = new Uint8Array(128 * 1024);
          controller.enqueue(chunk);
          controller.enqueue(chunk);
          controller.enqueue(Uint8Array.of(0));
        },
        cancel() { oversizedCancelled = true; },
      });
      return new Response(body as unknown as ConstructorParameters<typeof Response>[0], { headers: { "Content-Type": "image/svg+xml" } });
    }],
    ["plain", () => new Response(fixture.logoSvg, { headers: { "Content-Type": "text/plain" } })],
    ["redirected", () => Response.redirect("https://example.test/logo.svg")],
    ["malformed", () => svgResponse("<svg><path " + fixture.secrets.provider)],
    ["nonutf8", () => new Response(Uint8Array.of(0xff), { headers: { "Content-Type": "image/svg+xml" } })],
    ["tall", () => svgResponse('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 10000"><rect width="1" height="10000"/></svg>')],
    ["oversized-png", () => svgResponse(noisySvg)],
    ["offline", () => { throw new TypeError(fixture.secrets.provider); }],
  ]);
  const failed = [...responses.keys()];
  fixture.state.logoResponse = (slug) => responses.get(slug)?.() ?? svgResponse(fixture.logoSvg);
  const before = Date.now();
  const now = t.mock.method(Date, "now", () => before);
  const getIcon = (slug: string) => app.rpc(composioIconRpc, { slug });
  const normal = await getIcon("normal");
  assertPng(normal, "normal", Object.values(fixture.secrets));
  assert.deepEqual(await Promise.all(failed.map(getIcon)), failed.map(() => ({})));
  assert.equal(oversizedCancelled, true);
  responses.clear();
  now.mock.mockImplementation(() => before + 29_999);
  assert.deepEqual(await Promise.all(failed.map(getIcon)), failed.map(() => ({})));
  assert.equal(fixture.logoCalls.length, failed.length + 1);
  now.mock.mockImplementation(() => before + 30_000);
  const recovered = await Promise.all(failed.map(getIcon));
  assert.deepEqual(recovered, failed.map(() => normal));
  assert.equal(fixture.logoCalls.length, failed.length * 2 + 1);
  assert.equal(log.mock.callCount(), 0);
});

test("Composio uses a five-second deadline for the entire logo response", { timeout: 5000 }, async (t) => {
  const fixture = composioFixture(t);
  const { home } = await oauthHome(t);
  const app = runtime(t, home);
  const log = t.mock.method(console, "error", () => {});
  const deadline = new AbortController();
  const timeout = t.mock.method(nodeAbortSignal, "timeout", () => deadline.signal);
  const reading = gate();
  fixture.state.logoResponse = (_slug, signal) => {
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        signal.addEventListener("abort", () => controller.error(new Error(fixture.secrets.provider)), { once: true });
      },
      pull() { reading.resolve(); },
    });
    return new Response(body as unknown as ConstructorParameters<typeof Response>[0], { headers: { "Content-Type": "image/svg+xml" } });
  };
  const loading = app.rpc(composioIconRpc, { slug: "slow" });
  await reading.promise;
  deadline.abort();
  assert.deepEqual(await loading, {});
  assert.deepEqual(timeout.mock.calls.map(({ arguments: args }) => args), [[5000]]);
  assert.equal(log.mock.callCount(), 0);
});

test("Composio rasterizes captured logos, local SVG references and common SVG variants", { timeout: 5000 }, async (t) => {
  const fixture = composioFixture(t);
  const { home } = await oauthHome(t);
  const app = runtime(t, home);
  const variants = {
    ...composioLogoSamples,
    ...composioExtendedLogoSamples,
    ...composioRasterLogoSamples,
    local: svgDocument('<defs><linearGradient id="gradient"><stop stop-color="blue"/></linearGradient></defs>' +
      '<rect width="12" height="12" fill="url(#gradient)"/>'),
  };
  const samples = new Map(Object.entries(variants));
  fixture.state.logoResponse = (slug) => svgResponse(samples.get(slug)!);
  for (const slug of samples.keys()) {
    assertPng(await app.rpc(composioIconRpc, { slug }), slug, Object.values(fixture.secrets));
  }
});

test("Composio logo RPC returns only PNG for SVGs with script, external resources or interactive attributes", { timeout: 5000 }, async (t) => {
  const fixture = composioFixture(t);
  const { home } = await oauthHome(t);
  const app = runtime(t, home);
  const log = t.mock.method(console, "error", () => {});
  const external = [
    '<rect style="fill:url(https://example.test/palette.svg)"/>',
    '<rect filter="url(//example.test/filter.svg)"/>',
    '<rect fill="url(palette.svg)"/>',
    '<style>@import "theme.css";</style>',
    '<image href="https://example.test/logo.png"/>',
    '<image href="#local"/>',
    ...[
      'xlinkHref="//example.test/logo.png"', 'xlinkHref="relative.png"', 'xlink-href="relative.png"',
      'HREF="relative.png"', 'href="relative.png"', 'data-href-value="relative.png"', 'aria-label="//example.test/logo.png"',
    ].map((attribute) => "<use " + attribute + "/>"),
  ];
  const interactive = [
    'role="form"', 'type="submit"', 'action="local"', 'onclick=""', 'tabindex="0"', 'class="drawing"',
    'RoLe="img"', 'tabIndex="0"', 'formAction="local"', 'style="fill:red;position:fixed"', 'xml:base="local"',
  ].map((attribute) => '<rect width="1" height="1" ' + attribute + "/>");
  const metadata = '<title>Title</title><desc>Description</desc><metadata>https://example.test/metadata</metadata>' +
    "<!-- https://example.test/comment " + fixture.secrets.user + " -->";
  const contents = [
    ...external, ...interactive, '<script>' + fixture.secrets.provider + '</script>', metadata,
  ];
  const samples = contents.map((content) => svgDocument(svgDrawing + content));
  samples.push('<?xml version="1.0"?><!DOCTYPE svg SYSTEM "https://example.test/icon.dtd">' +
    svgDocument(svgDrawing + '<g xmlns:inkscape="https://example.test/editor" inkscape:version="1">' + metadata + '</g>'));
  fixture.state.logoResponse = (slug) => svgResponse(samples[Number(slug.slice(7))]!);
  for (const [index] of samples.entries()) {
    const slug = "sample-" + index;
    const result = await app.rpcRaw(composioIconRpc.name, { slug }) as { png?: string };
    assertPng(result, slug, [...Object.values(fixture.secrets), fixture.mcpUrl(1), "theme.css", "relative.png", "Description"]);
  }
  assert.equal(fixture.logoCalls.length, samples.length);
  assert.equal(log.mock.callCount(), 0);
});

test("Composio lists stay available while an independent icon request is pending", { timeout: 5000 }, async (t) => {
  const fixture = composioFixture(t);
  const { home } = await oauthHome(t);
  const app = runtime(t, home);
  await app.rpc(composioKeyRpc, { apiKey: fixture.secrets.project });
  const starting = gate();
  const release = gate();
  fixture.state.logoResponse = async () => {
    starting.resolve();
    await release.promise;
    return svgResponse(fixture.logoSvg);
  };
  const pending = app.rpc(composioIconRpc, { slug: "gmail" });
  try {
    await starting.promise;
    const [catalog, connected] = await Promise.all([
      app.rpc(composioToolkitsRpc, { search: "" }), app.rpc(composioConnectedAppsRpc, {}),
    ]);
    assert.equal(catalog.cursor, "page-two");
    assert.equal(catalog.items[0]?.name, "Gmail");
    assert.equal(connected.items[0]?.name, "Gmail");
    assert.equal(fixture.logoCalls.length, 1);
  } finally {
    release.resolve();
  }
  assertPng(await pending, "gmail", Object.values(fixture.secrets));
});

test("Composio icon RPC shares eight request slots and deduplicates pending slugs", { timeout: 5000 }, async (t) => {
  const fixture = composioFixture(t);
  const { home } = await oauthHome(t);
  const app = runtime(t, home);
  const firstBatch = gate();
  const release = gate();
  let active = 0;
  let peak = 0;
  fixture.state.logoResponse = async () => {
    peak = Math.max(peak, ++active);
    if (active === 8) firstBatch.resolve();
    await release.promise;
    active--;
    return svgResponse(fixture.logoSvg);
  };
  const slugs = Array.from({ length: 13 }, (_, index) => "app-" + index);
  const getIcon = (slug: string) => app.rpc(composioIconRpc, { slug });
  const requests = Promise.all([...slugs, slugs[0]!, slugs[12]!].map(getIcon));
  try {
    await firstBatch.promise;
    assert.equal(fixture.logoCalls.length, 8);
  } finally {
    release.resolve();
  }
  const results = await requests;
  assert.equal(peak, 8);
  assert.deepEqual(fixture.logoCalls.map(({ url }) => url.split("/").at(-1)).sort(), [...slugs].sort());
  for (const result of results) assertPng(result, "concurrent", Object.values(fixture.secrets));
});

test("Composio evicts the least recently used icon after 500 entries", { timeout: 5000 }, async (t) => {
  const fixture = composioFixture(t);
  const { home } = await oauthHome(t);
  const app = runtime(t, home);
  const getIcon = (index: number) => app.rpc(composioIconRpc, { slug: "cache-" + index });
  for (let index = 0; index < 500; index++) await getIcon(index);
  await getIcon(0);
  assert.equal(fixture.logoCalls.length, 500);
  await getIcon(500);
  await getIcon(0);
  assert.equal(fixture.logoCalls.length, 501);
  await getIcon(1);
  assert.equal(fixture.logoCalls.length, 502);
});

for (const [label, slugs, expected] of [
  ["limits a page to 50 toolkits", Array.from({ length: 51 }, (_, index) => "toolkit-" + index),
    Array.from({ length: 50 }, (_, index) => "toolkit-" + index)],
  ["deduplicates a page by slug", ["gmail", "slack", "gmail"], ["gmail", "slack"]],
] as const) {
  test("Composio " + label, async (t) => {
    const fixture = composioFixture(t);
    const { home } = await oauthHome(t);
    const app = runtime(t, home);
    fixture.state.toolkitSlugs = [...slugs];
    await app.rpc(composioKeyRpc, { apiKey: fixture.secrets.project });
    const { items, cursor } = await app.rpc(composioToolkitsRpc, { search: "" });
    assert.deepEqual(items.map(({ slug }) => slug), expected);
    assert.equal(cursor, "page-two");
    assert.equal(fixture.logoCalls.length, 0);
    for (const value of Object.values(fixture.secrets)) assert.ok(!JSON.stringify(items).includes(value));
  });
}

test("Composio catalog paginates search, filters upstream fields, retries links, and supports rename and idempotent remove", async (t) => {
  const fixture = composioFixture(t);
  const { home } = await oauthHome(t);
  const app = runtime(t, home);
  const log = t.mock.method(console, "error", () => {});
  await app.rpc(composioKeyRpc, { apiKey: fixture.secrets.project });
  const page = await app.rpc(composioToolkitsRpc, { search: "mail" });
  assert.equal(page.items[0]?.name, "Gmail");
  assert.equal(page.items[0]?.description, undefined);
  assert.equal(page.cursor, "page-two");
  const more = await app.rpc(composioToolkitsRpc, { search: " mail ", cursor: page.cursor });
  assert.equal(more.items[0]?.slug, "github");
  assert.equal(fixture.calls.at(-1)?.params.get("search"), "mail");
  assert.equal(fixture.calls.at(-1)?.params.get("limit"), "50");
  const tools = await app.rpc(composioToolsRpc, { slug: "gmail" });
  assert.equal(tools.tools[0]?.name, "Send");
  assert.equal(fixture.calls.at(-1)?.params.get("toolkit_slug"), "gmail");
  assert.equal(fixture.calls.at(-1)?.params.get("limit"), "50");
  fixture.state.missing.add(1);
  const link = await app.rpc(composioConnectRpc, { slug: "gmail", alias: "work" });
  assert.deepEqual(link, { url: fixture.authorization, accountId: "account-fixture" });
  assert.equal(fixture.state.sessions, 2);
  assert.deepEqual(fixture.calls.at(-1)?.body, { toolkit: "gmail", alias: "work" });
  assert.deepEqual(await app.rpc(composioRenameRpc, { slug: "gmail", accountId: link.accountId, alias: "new" }), { ok: true });
  const list = await app.rpc(composioAccountsRpc, { slug: "gmail" });
  assert.deepEqual(list.accounts, [{ id: "account-fixture", slug: "gmail", alias: "new", name: "Test account", state: "connected" }]);
  fixture.state.removeStatus = 404;
  assert.deepEqual(await app.rpc(composioRemoveRpc, { slug: "gmail", accountId: link.accountId }), { ok: true });
  assert.equal(fixture.calls.at(-1)?.params.get("revoke_on_delete"), "true");
  fixture.state.invalidKey = true;
  await assert.rejects(app.rpc(composioToolkitsRpc, { search: "mail" }), /^Error: composioUnavailable$/);
  const state = await app.rpc(composioStatusRpc, {});
  assert.equal(state.state, "invalid");
  const visible = JSON.stringify([page, more, tools, link, list, state, log.mock.calls]);
  for (const value of [...Object.values(fixture.secrets), fixture.mcpUrl(1), fixture.mcpUrl(2)]) assert.ok(!visible.includes(value));
});

test("Composio keeps managed names unique, skips export, and coexists with an OAuth entry", async (t) => {
  const fixture = composioFixture(t);
  const oauth = await oauthFixture(t);
  const { home } = await oauthHome(t);
  const app = runtime(t, home);
  assert.equal(switchboardSettings.schema.safeParse({
    ...initial, servers: [{ ...staticEntry, name: initial.composio.name }],
  }).success, false);
  const oauthEntry = { name: "test11", enabled: true, auth: "oauth" as const, config: { type: "http" as const, url: oauth.resource } };
  app.setValues({ composio: { name: "router", enabled: true }, servers: [staticEntry, oauthEntry] });
  await app.rpc(composioKeyRpc, { apiKey: fixture.secrets.project });
  const pending = await app.rpc(oauthStartRpc, { name: "test11" });
  const auth = new URL(pending.url);
  const callback = new URL(auth.searchParams.get("redirect_uri")!);
  for (const [key, val] of [["state", auth.searchParams.get("state")!], ["code", oauth.secrets.code], ["iss", oauth.issuer]]) callback.searchParams.set(key, val);
  assert.deepEqual(await app.rpc(oauthFinishRpc, { callbackUrl: callback.href }), { ok: true });
  const joined = await app.open();
  assert.deepEqual(Object.keys(joined!.mcpServers).sort(), ["router", "static", "test11"]);
  const exported = await app.rpc(exportRpc, { format: "claude" });
  assert.deepEqual(exported.skipped, [{ name: "router", reason: "exportComposio" }]);
  assert.deepEqual(JSON.parse(exported.text).mcpServers.test11, { type: "http", url: oauth.resource });
  assert.ok(!exported.text.includes(fixture.secrets.project));
  await app.rpc(composioLogoutRpc, {});
  assert.deepEqual(Object.keys((await app.open())!.mcpServers).sort(), ["static", "test11"]);
});
