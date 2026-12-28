import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { test } from "node:test";
import { composioKeyRpc, composioLogoutRpc, composioStartRpc, composioStatusRpc } from "../shared/composio-contracts.ts";
import { exportRpc } from "../shared/connection-contracts.ts";
import { oauthFinishRpc, oauthStartRpc } from "../shared/oauth-contracts.ts";
import { switchboardSettings } from "../shared/switchboard.ts";
import { nodeAbortSignal } from "./abort-signal.ts";
import { composioFixture } from "./fixtures/composio.ts";
import { oauthFixture, oauthHome } from "./fixtures/oauth.ts";
import { gate, gateway, initial, runtime, send, staticEntry } from "./fixtures/composio-runtime.ts";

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

test("Composio probe tells an upstream 502 apart from an unreachable upstream", async (t) => {
  const fixture = composioFixture(t);
  const { home } = await oauthHome(t);
  const app = runtime(t, home);
  t.mock.method(console, "error", () => {});
  await app.rpc(composioKeyRpc, { apiKey: fixture.secrets.project });
  const fixtureFetch = fetch;
  let reachable = true;
  t.mock.method(globalThis, "fetch", async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    if (String(input) !== fixture.mcpUrl(1)) return fixtureFetch(input, init);
    if (!reachable) throw new TypeError("fetch failed");
    return new Response(null, { status: 502, headers: { "X-Switchboard-Gateway-Error": "unreachable" } });
  });
  const { ms: _upstreamMs, ...upstream } = await app.probe();
  assert.deepEqual(upstream, { ok: false, stage: "connect", message: "probeHttpError", status: 502 });
  reachable = false;
  const { ms: _networkMs, ...network } = await app.probe();
  assert.deepEqual(network, { ok: false, stage: "connect", message: "probeConnectFailed" });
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

test("Composio keeps managed names unique, skips export, and coexists with an OAuth entry", async (t) => {
  const fixture = composioFixture(t);
  const oauth = await oauthFixture(t);
  const { home } = await oauthHome(t);
  const app = runtime(t, home);
  assert.equal(switchboardSettings.schema.safeParse({
    ...initial, servers: [{ ...staticEntry, name: initial.composio.name }],
  }).success, false);
  const oauthEntry = { id: "test11", name: "test11", enabled: true, auth: "oauth" as const, config: { type: "http" as const, url: oauth.resource } };
  app.setValues({ composio: { name: "router", enabled: true }, servers: [staticEntry, oauthEntry] });
  await app.rpc(composioKeyRpc, { apiKey: fixture.secrets.project });
  const pending = await app.rpc(oauthStartRpc, { name: "test11" });
  const auth = new URL(pending.url);
  const callback = new URL(auth.searchParams.get("redirect_uri")!);
  for (const [key, val] of [["state", auth.searchParams.get("state")!], ["code", oauth.secrets.code], ["iss", oauth.issuer]]) callback.searchParams.set(key, val);
  assert.deepEqual(await app.rpc(oauthFinishRpc, { callbackUrl: callback.href }), { ok: true });
  const joined = await app.open();
  assert.deepEqual(Object.keys(joined!.mcpServers).sort(), ["router", "static", "test11"]);
  const exported = await app.rpc(exportRpc, { format: "claude", serverIds: [staticEntry.id, oauthEntry.id] });
  assert.deepEqual(exported.skipped, [{ name: "router", reason: "exportComposio" }]);
  assert.deepEqual(JSON.parse(exported.text).mcpServers.test11, { type: "http", url: oauth.resource });
  assert.ok(!exported.text.includes(fixture.secrets.project));
  await app.rpc(composioLogoutRpc, {});
  assert.deepEqual(Object.keys((await app.open())!.mcpServers).sort(), ["static", "test11"]);
});

test("gateway passcodes are bound to a server, an agent, and the route type", async (t) => {
  const fixture = composioFixture(t);
  const oauth = await oauthFixture(t);
  const { home } = await oauthHome(t);
  const app = runtime(t, home);
  const entry = { id: "managed-a", name: "oauth-a", enabled: true, auth: "oauth" as const,
    config: { type: "http" as const, url: oauth.resource } };
  app.setValues({ ...initial, servers: [entry, { ...entry, id: "managed-b", name: "oauth-b" }] });
  await app.rpc(composioKeyRpc, { apiKey: fixture.secrets.project });
  const pending = await app.rpc(oauthStartRpc, { name: entry.name });
  const redirect = new URL(pending.url);
  const callback = new URL(redirect.searchParams.get("redirect_uri")!);
  for (const [key, value] of [["state", redirect.searchParams.get("state")!], ["code", oauth.secrets.code], ["iss", oauth.issuer]]) {
    callback.searchParams.set(key, value);
  }
  assert.deepEqual(await app.rpc(oauthFinishRpc, { callbackUrl: callback.href }), { ok: true });
  const first = await gateway(app, entry.name);
  const second = await gateway(app, "oauth-b");
  const composio = await gateway(app);
  const otherAgent = (await app.open({ agentId: "other/agent" }))!.mcpServers[entry.name];
  assert.equal(otherAgent.type, "http");
  const authorization = (config: typeof first) => ({ Authorization: config.headers!.Authorization });
  for (const config of [first, second, composio, otherAgent]) {
    assert.equal((await send(config)).status, 200);
  }
  for (const [target, source] of [
    [second, first], [first, second], [composio, first], [first, composio], [otherAgent, first], [first, otherAgent],
  ]) {
    const rejected = await send(target, authorization(source));
    assert.equal(rejected.status, 401);
    assert.equal(rejected.headers.has("www-authenticate"), false);
    assert.equal(await rejected.text(), "");
  }
});
