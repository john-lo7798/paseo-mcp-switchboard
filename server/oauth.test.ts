import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, readFile, stat, writeFile, rename, rmdir } from "node:fs/promises";
import { Server, request } from "node:http";
import { test, type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import type { PluginServerContext, PluginSessionOpenRequest } from "@getpaseo/plugin/server";
import type { ZodType } from "zod";
import contribute from "../index.server.ts";
import { exportRpc, prepareTestRpc, testSubscription, type ProbeResult } from "../shared/connection-contracts.ts";
import { credentialsClearRpc, oauthDisconnectRpc, oauthFinishRpc, oauthStartRpc, oauthStatusRpc } from "../shared/oauth-contracts.ts";
import { switchboardSettings, type McpServerConfig } from "../shared/switchboard.ts";
import { oauthFixture, oauthHome } from "./fixtures/oauth.ts";
import { createOAuth, parseOAuthCallback } from "./oauth.ts";
import { createCredentialStore } from "./store.ts";

const baseRequest: PluginSessionOpenRequest = {
  agentId: "fixture-agent", workspaceId: null, provider: "codex", cwd: "/tmp", reason: "resume", purpose: "interactive",
  title: null, background: false, labels: {}, metadata: {}, tools: [], env: {}, mcpServers: {},
};
const staticEntry = { name: "static", enabled: true, config: { type: "stdio", command: "fixture-command" } } as const;
const entries = (url: string) => [staticEntry, { name: "managed", enabled: true, auth: "oauth", config: {
  type: "http", url, alwaysLoad: true,
  headers: { "Authorization": "ignored-static-secret", Cookie: "ignored-cookie", "X-Configured": "configured" },
} }];

function runtime(t: TestContext, home: string, url: string) {
  let values = switchboardSettings.schema.parse({ servers: entries(url) });
  let readFailure: "invalid" | "throw" | undefined;
  type Handler = (input: unknown, context?: { signal: AbortSignal; push: (value: ProbeResult) => Promise<void> }) => unknown;
  const handlers = new Map<string, Handler>();
  let hook: ((data: { request: PluginSessionOpenRequest }) => Promise<{ mcpServers: Record<string, McpServerConfig> } | undefined>) | undefined;
  const previous = process.env.PASEO_HOME;
  process.env.PASEO_HOME = home;
  try {
    const cleanup = contribute({
      registerSettings: () => ({ read: async () => {
        if (readFailure === "throw") throw new Error("fixture read error");
        return readFailure ? { status: readFailure } : { status: "ready", values, revision: "saved" };
      } }),
      addHook: (_name: string, callback: typeof hook) => { hook = callback; return () => {}; },
      handle: (method: { name: string }, handler: Handler) => { handlers.set(method.name, handler); },
    } as unknown as PluginServerContext);
    t.after(cleanup);
    assert.ok(hook);
    return {
      cleanup,
      setEntries(servers: unknown) { values = switchboardSettings.schema.parse({ servers }); },
      setReadFailure(failure?: typeof readFailure) { readFailure = failure; },
      hook,
      async rpc<T>(contract: { name: string; output: ZodType<T> }, input: unknown) {
        return contract.output.parse(await handlers.get(contract.name)!(input));
      },
      async probe(): Promise<ProbeResult[]> {
        const { ticket } = prepareTestRpc.output.parse(await handlers.get(prepareTestRpc.name)!({ name: "managed", revision: "saved" }));
        const events: ProbeResult[] = [];
        await handlers.get(testSubscription.name)!({ ticket }, {
          signal: new AbortController().signal, push: async (event) => { events.push(testSubscription.event.parse(event)); },
        });
        return events;
      },
    };
  } finally {
    if (previous === undefined) delete process.env.PASEO_HOME;
    else process.env.PASEO_HOME = previous;
  }
}
type Runtime = ReturnType<typeof runtime>;
type Fixture = Awaited<ReturnType<typeof oauthFixture>>;

function callback(authorization: string, fixture: Fixture) {
  const auth = new URL(authorization);
  const address = new URL(auth.searchParams.get("redirect_uri")!);
  address.searchParams.set("state", auth.searchParams.get("state")!);
  address.searchParams.set("iss", fixture.issuer);
  address.searchParams.set("code", fixture.secrets.code);
  return address;
}

async function login(app: Runtime, fixture: Fixture) {
  const prepared = await app.rpc(oauthStartRpc, { name: "managed" });
  const url = callback(prepared.url, fixture);
  assert.deepEqual(await app.rpc(oauthFinishRpc, { callbackUrl: url.href }), { ok: true });
  return prepared;
}

async function managedConfig(app: Runtime, name = "managed") {
  const reply = await app.hook({ request: baseRequest });
  const config = reply?.mcpServers[name];
  assert.ok(config?.type === "http");
  return config;
}

function useMcp(config: Extract<McpServerConfig, { type: "http" }>) {
  return fetch(config.url, {
    method: "POST", headers: {
      ...config.headers, "Content-Type": "application/json", "Mcp-Protocol-Version": "2025-11-25",
      Cookie: "client-cookie", "X-Client-Private": "client-only",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
  });
}

test("OAuth settings keep version one, normalize HTTPS URLs, and allow loopback HTTP only", () => {
  const schema = switchboardSettings.schema;
  assert.equal(switchboardSettings.version, 1);
  const valid = schema.parse({ servers: entries("https://mcp.example.com/stream/") });
  assert.deepEqual(valid.servers[1], entries("https://mcp.example.com/stream")[1]);
  for (const host of ["localhost", "127.0.0.1"]) {
    assert.equal(schema.safeParse({ servers: entries("http://" + host + ":9100/mcp") }).success, true);
  }
  assert.equal(schema.safeParse({ servers: entries("http://mcp.example.com/stream") }).success, false);
  assert.equal(schema.safeParse({ servers: [{ ...staticEntry, auth: "oauth" }] }).success, false);
  assert.equal(schema.safeParse({ servers: [{ name: "legacy", enabled: true, auth: "oauth", config: {
    type: "sse", url: "https://mcp.example.com/stream",
  } }] }).success, false);
});

for (const [metadata, discovery] of [["header", "oauth"], ["path", "oidc-insert"], ["root", "oidc-append"]] as const) {
  test("discovers " + metadata + " PRM and " + discovery + " metadata before DCR and PKCE exchange", async (t) => {
    const fixture = await oauthFixture(t, { metadata, discovery });
    const { home } = await oauthHome(t);
    const app = runtime(t, home, fixture.resource);
    assert.equal((await app.probe())[0].needsLogin, true);
    const prepared = await app.rpc(oauthStartRpc, { name: "managed" });
    const auth = new URL(prepared.url);
    const status = await app.rpc(oauthStatusRpc, {});
    assert.equal(status.entries[0].pending?.url, prepared.url);
    assert.equal(status.entries[0].state, "pending");
    assert.equal(auth.searchParams.get("scope"), metadata === "header" ? "fixture:header" : "fixture:read fixture:write");
    assert.equal(auth.searchParams.get("resource"), fixture.resource);
    assert.equal(auth.searchParams.get("code_challenge_method"), "S256");
    assert.equal(JSON.parse(fixture.calls.find(({ path }) => path === "/register")!.text).token_endpoint_auth_method, "none");
    if (metadata === "header") {
      const response = await fetch(prepared.url);
      assert.equal(response.status, 200);
      assert.equal(response.headers.get("referrer-policy"), "no-referrer");
      assert.equal(response.headers.get("cache-control"), "no-store");
      assert.equal(response.headers.get("content-security-policy"), "default-src 'none'");
    } else {
      const pasted = callback(prepared.url, fixture);
      pasted.port = "19400"; // Mobile pastes can contain a different port.
      const address = metadata === "root" ? pasted.href.slice("http://".length) : pasted.href;
      assert.deepEqual(await app.rpc(oauthFinishRpc, { callbackUrl: " " + address + " " }), { ok: true });
    }
    const grant = new URLSearchParams(fixture.calls.find(({ path }) => path === "/token")!.text);
    assert.equal(grant.get("resource"), fixture.resource);
    assert.equal(grant.get("redirect_uri"), auth.searchParams.get("redirect_uri"));
    assert.equal(createHash("sha256").update(grant.get("code_verifier")!).digest("base64url"), auth.searchParams.get("code_challenge"));
    assert.equal((await app.rpc(oauthStatusRpc, {})).entries[0].state, "connected");
  });
}

const oauthMetadataPath = "/.well-known/oauth-authorization-server";
const protectedResourcePath = "/.well-known/oauth-protected-resource";

for (const scope of [undefined, "fixture:legacy"] as const) {
  test("legacy discovery uses the resource origin and completes OAuth " + (scope ? "with challenge scope" : "without scope"), async (t) => {
    const fixture = await oauthFixture(t, { metadata: "legacy", legacyScope: scope, colonCredentials: true });
    const { home } = await oauthHome(t);
    const app = runtime(t, home, fixture.resource);
    const log = t.mock.method(console, "error", () => {});
    const prepared = await login(app, fixture);
    assert.equal(prepared.issuer, fixture.origin);
    assert.equal(new URL(prepared.url).searchParams.get("scope"), scope ?? null);
    assert.deepEqual(fixture.calls.slice(0, 4).map(({ path }) => path), [
      "/v1/mcp", protectedResourcePath + "/v1/mcp", protectedResourcePath, oauthMetadataPath,
    ]);
    const config = await managedConfig(app);
    assert.equal((await useMcp(config)).status, 200);
    assert.equal(fixture.calls.at(-1)?.headers.authorization, "Bearer " + fixture.secrets.access);
    fixture.invalidated.add(fixture.state.access);
    assert.equal((await useMcp(config)).status, 200);
    assert.equal(fixture.state.refreshes, 1);
    assert.equal(fixture.calls.at(-1)?.headers.authorization, "Bearer " + fixture.state.access);
    const tokenRequests = fixture.calls.filter(({ path }) => path === "/token").map(({ text }) => new URLSearchParams(text));
    assert.deepEqual(tokenRequests.map((form) => form.get("grant_type")), ["authorization_code", "refresh_token"]);
    assert.deepEqual(tokenRequests.map((form) => form.get("resource")), [fixture.resource, fixture.resource]);
    assert.equal(log.mock.callCount(), 0);
  });
}

test("legacy fallback is refused when either PRM endpoint returns 500 or malformed JSON", async (t) => {
  for (const at of ["path", "root"] as const) {
    for (const kind of ["serverError", "invalidJson"] as const) {
      const fixture = await oauthFixture(t, { metadata: "legacy", prmFailure: { at, kind } });
      const { home } = await oauthHome(t);
      const app = runtime(t, home, fixture.resource);
      await assert.rejects(app.rpc(oauthStartRpc, { name: "managed" }), /^Error: oauthUnavailable$/);
      assert.deepEqual(fixture.calls.map(({ path }) => path), [
        "/v1/mcp", protectedResourcePath + "/v1/mcp", ...(at === "root" || kind === "serverError" ? [protectedResourcePath] : []),
      ]);
    }
  }
});

test("a valid root PRM takes precedence when the path PRM returns 405", async (t) => {
  const fixture = await oauthFixture(t, { metadata: "root", prmFailure: { at: "path", kind: "methodNotAllowed" } });
  const { home } = await oauthHome(t);
  const app = runtime(t, home, fixture.resource);
  const prepared = await login(app, fixture);
  assert.equal(prepared.issuer, fixture.issuer);
  assert.equal(new URL(prepared.url).searchParams.get("scope"), "fixture:read fixture:write");
  assert.deepEqual(fixture.calls.slice(0, 4).map(({ path }) => path), [
    "/workspace/mcp", protectedResourcePath + "/workspace/mcp", protectedResourcePath, oauthMetadataPath + "/as/tenant",
  ]);
});

test("legacy fallback requires a 401 challenge before trying authorization server metadata", async (t) => {
  const fixture = await oauthFixture(t, { metadata: "legacy", legacyChallengeStatus: 403 });
  const { home } = await oauthHome(t);
  const app = runtime(t, home, fixture.resource);
  await assert.rejects(app.rpc(oauthStartRpc, { name: "managed" }), /^Error: oauthUnavailable$/);
  assert.equal(fixture.calls.some(({ path }) => path === oauthMetadataPath), false);
});

test("legacy fallback rejects an issuer that differs byte-for-byte from the resource origin", async (t) => {
  const fixture = await oauthFixture(t, { metadata: "legacy", mismatchedIssuer: true });
  const { home } = await oauthHome(t);
  const app = runtime(t, home, fixture.resource);
  const log = t.mock.method(console, "error", () => {});
  await assert.rejects(app.rpc(oauthStartRpc, { name: "managed" }), /^Error: oauthUnavailable$/);
  assert.equal(fixture.calls.some(({ path }) => path === oauthMetadataPath), true);
  assert.equal(fixture.state.registrations, 0);
  assert.deepEqual(log.mock.calls.map(({ arguments: args }) => args), [["[switchboard] oauth start failed: oauthInvalidMetadata (127.0.0.1)"]]);
});

test("parses the exact iOS Safari callback paste and preserves percent encoding", () => {
  const sample = "127.0.0.1:47391/oauth/callback/s0test?code=abc123&state=xyz789&iss=https%3A%2F%2Fauth.example.com";
  for (const address of [sample, "http://" + sample, "HTTP://" + sample]) {
    const callback = parseOAuthCallback(" " + address + " ");
    assert.equal(callback?.href, "http://" + sample);
    assert.equal(callback.searchParams.get("iss"), "https://auth.example.com");
  }
  assert.equal(parseOAuthCallback("http://@" + sample), undefined);
  assert.equal(parseOAuthCallback(sample + "#"), undefined);
  assert.equal(parseOAuthCallback("https://example.com/oauth/callback/s0test"), undefined);
});

test("rejects a byte-different discovery issuer before registering a client", async (t) => {
  const fixture = await oauthFixture(t, { mismatchedIssuer: true });
  const { home } = await oauthHome(t);
  const app = runtime(t, home, fixture.resource);
  await assert.rejects(app.rpc(oauthStartRpc, { name: "managed" }), /^Error: oauthUnavailable$/);
  assert.equal(fixture.state.registrations, 0);
});

test("OAuth fetch rejects redirects and oversized metadata without following the target", async (t) => {
  const { home } = await oauthHome(t);
  const redirected = await oauthFixture(t);
  const large = await oauthFixture(t);
  redirected.redirectMetadata();
  large.sendLargeMetadata();
  const app = runtime(t, home, redirected.resource);
  await assert.rejects(app.rpc(oauthStartRpc, { name: "managed" }), /^Error: oauthUnavailable$/);
  assert.equal(redirected.calls.some(({ path }) => path === "/unexpected-redirect"), false);
  app.setEntries(entries(large.resource));
  await assert.rejects(app.rpc(oauthStartRpc, { name: "managed" }), /^Error: oauthUnavailable$/);
  assert.equal(large.state.registrations, 0);
});

test("rejects a wrong callback path, wrong issuer, missing issuer and state replay", async (t) => {
  const fixture = await oauthFixture(t);
  const { home } = await oauthHome(t);
  const app = runtime(t, home, fixture.resource);
  const prepare = async () => callback((await app.rpc(oauthStartRpc, { name: "managed" })).url, fixture);
  const finish = (url: URL) => app.rpc(oauthFinishRpc, { callbackUrl: url.href });
  const wrongPath = await prepare();
  wrongPath.pathname = "/oauth/callback/" + "0".repeat(16);
  assert.deepEqual(await finish(wrongPath), { ok: false, detail: "stateMismatch" });
  const wrongIssuer = await prepare();
  wrongIssuer.searchParams.set("iss", fixture.issuer + "/");
  assert.deepEqual(await finish(wrongIssuer), { ok: false, detail: "issMismatch" });
  const noIssuer = await prepare();
  noIssuer.searchParams.delete("iss");
  assert.deepEqual(await finish(noIssuer), { ok: false, detail: "issMismatch" });
  assert.equal(fixture.state.exchanges, 0);
  const valid = await prepare();
  const results = await Promise.all([finish(valid), finish(valid)]);
  assert.equal(results.filter(({ ok }) => ok).length, 1);
  assert.equal(fixture.state.exchanges, 1);
});

test("invalid client during exchange re-registers and requires a fresh authorization code", async (t) => {
  const fixture = await oauthFixture(t);
  const { home } = await oauthHome(t);
  const app = runtime(t, home, fixture.resource);
  await login(app, fixture);
  const reused = await app.rpc(oauthStartRpc, { name: "managed" });
  assert.equal(fixture.state.registrations, 1);
  fixture.state.exchangeError = "invalid_client";
  assert.deepEqual(await app.rpc(oauthFinishRpc, { callbackUrl: callback(reused.url, fixture).href }),
    { ok: false, detail: "exchangeFailed" });
  assert.equal(fixture.state.exchanges, 2);
  assert.equal(fixture.state.registrations, 2);
  const fresh = (await app.rpc(oauthStatusRpc, {})).entries[0].pending!.url;
  assert.notEqual(new URL(fresh).searchParams.get("state"), new URL(reused.url).searchParams.get("state"));
});

test("forwards only allowed headers, single-flights a 401 refresh, and respects the cooldown", async (t) => {
  const fixture = await oauthFixture(t);
  const { home, file } = await oauthHome(t);
  const app = runtime(t, home, fixture.resource);
  await login(app, fixture);
  const config = await managedConfig(app);
  assert.equal(config.alwaysLoad, true);
  assert.match(config.headers?.Authorization ?? "", /^Bearer [\da-f]{64}$/);
  const bodyTooLarge = await fetch(config.url, { method: "POST", headers: config.headers, body: Buffer.alloc(5 * 1024 * 1024 + 1) });
  assert.equal(bodyTooLarge.status, 413);
  fixture.invalidated.add(fixture.state.access);
  const responses = await Promise.all(Array.from({ length: 4 }, () => useMcp(config)));
  for (const response of responses) {
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("mcp-session-id"), "fixture-session");
    assert.equal(response.headers.has("www-authenticate"), false);
    assert.equal(response.headers.has("x-upstream-private"), false);
    await response.text();
  }
  assert.equal(fixture.state.refreshes, 1);
  const latest = fixture.calls.filter(({ path }) => path === "/workspace/mcp").at(-1)!;
  assert.equal(latest.headers.cookie, undefined);
  assert.equal(latest.headers["x-client-private"], undefined);
  assert.equal(latest.headers["x-configured"], "configured");
  assert.equal(latest.headers["mcp-protocol-version"], "2025-11-25");
  assert.equal(latest.headers.authorization, "Bearer " + fixture.state.access);
  assert.equal(JSON.parse(await readFile(file, "utf8")).oauth[fixture.resource].tokens.refresh_token, fixture.state.refresh);
  fixture.invalidated.add(fixture.state.access);
  assert.equal((await useMcp(config)).status, 403);
  assert.equal(fixture.state.refreshes, 1);
  assert.equal((await app.rpc(oauthStatusRpc, {})).entries[0].state, "needsRelogin");
});

test("expired tokens refresh before proxying and invalid_grant is terminal", async (t) => {
  const fixture = await oauthFixture(t);
  fixture.state.initExpiry = 1;
  const { home, file } = await oauthHome(t);
  const app = runtime(t, home, fixture.resource);
  await login(app, fixture);
  const config = await managedConfig(app);
  const now = Date.now();
  t.mock.method(Date, "now", () => now + 2000);
  fixture.state.refreshError = "invalid_grant";
  const results = await Promise.all([useMcp(config), useMcp(config)]);
  assert.deepEqual(results.map(({ status }) => status), [403, 403]);
  assert.equal((await useMcp(config)).status, 403);
  assert.equal(fixture.state.refreshes, 1);
  const record = JSON.parse(await readFile(file, "utf8")).oauth[fixture.resource];
  assert.equal(record.problem, "relogin");
  assert.equal(record.tokens, undefined);
});

test("gateway streams MCP data and aborts upstream when the caller disconnects", { timeout: 5000 }, async (t) => {
  const fixture = await oauthFixture(t);
  const { home } = await oauthHome(t);
  const app = runtime(t, home, fixture.resource);
  await login(app, fixture);
  const config = await managedConfig(app);
  const abort = new AbortController();
  const closed = fixture.waitForStreamClose();
  const result = await fetch(config.url, { headers: config.headers, signal: abort.signal });
  assert.equal(result.headers.get("content-type"), "text/event-stream");
  const reader = result.body!.getReader();
  assert.match(Buffer.from((await reader.read()).value!).toString("utf8"), /stream started/);
  abort.abort();
  await closed;
});

test("probe uses the gateway and status, export, failures and logs expose no fixture secrets", async (t) => {
  const fixture = await oauthFixture(t);
  const { home } = await oauthHome(t);
  const app = runtime(t, home, fixture.resource);
  const log = t.mock.method(console, "error", () => {});
  fixture.state.tokenType = "mac";
  const rejected = await app.rpc(oauthStartRpc, { name: "managed" });
  assert.deepEqual(await app.rpc(oauthFinishRpc, { callbackUrl: callback(rejected.url, fixture).href }),
    { ok: false, detail: "exchangeFailed" });
  fixture.state.tokenType = "Bearer";
  await login(app, fixture);
  const config = await managedConfig(app);
  const probe = await app.probe();
  assert.equal(probe[0].ok, true);
  assert.equal(probe[0].toolCount, 1);
  assert.equal(probe[0].server, undefined);
  assert.equal(probe[0].toolNames, undefined);
  assert.equal(fixture.calls.filter(({ path }) => path === "/workspace/mcp").at(-1)?.headers.authorization,
    "Bearer " + fixture.secrets.access);
  const exported = await app.rpc(exportRpc, { format: "claude" });
  assert.deepEqual(JSON.parse(exported.text).mcpServers.managed, { type: "http", url: fixture.resource });
  assert.deepEqual(exported.notes, [{ name: "managed", note: "exportOAuthClaude" }]);
  assert.equal(exported.containsSecrets, false);
  const visible = JSON.stringify([probe, config, exported, rejected, await app.rpc(oauthStatusRpc, {}), log.mock.calls]);
  for (const secret of Object.values(fixture.secrets)) assert.ok(!visible.includes(secret));
  assert.deepEqual(log.mock.calls.map(({ arguments: args }) => args), [["[switchboard] oauth exchange failed: unsupportedOperation (127.0.0.1)"]]);
});

test("colon-delimited OAuth tokens survive exchange, reload, gateway forwarding and refresh", async (t) => {
  const fixture = await oauthFixture(t, { colonCredentials: true });
  const { home, file } = await oauthHome(t);
  const app = runtime(t, home, fixture.resource);
  const prepared = await login(app, fixture);
  const clientId = new URL(prepared.url).searchParams.get("client_id");
  assert.equal(clientId, "fixture-user:fixture-grant:fixture-client-1");
  const exchange = new URLSearchParams(fixture.calls.find(({ path }) => path === "/token")!.text);
  assert.equal(exchange.get("client_id"), clientId);
  assert.equal(exchange.get("code"), fixture.secrets.code);
  const saved = JSON.parse(await readFile(file, "utf8"));
  assert.equal(saved.oauth[fixture.resource].tokens.access_token, fixture.secrets.access);
  assert.equal(saved.oauth[fixture.resource].tokens.refresh_token, fixture.secrets.refresh);
  await app.cleanup();
  const restarted = runtime(t, home, fixture.resource);
  const config = await managedConfig(restarted);
  assert.equal((await useMcp(config)).status, 200);
  assert.equal(fixture.calls.at(-1)?.headers.authorization, "Bearer " + fixture.secrets.access);
  fixture.invalidated.add(fixture.secrets.access);
  assert.equal((await useMcp(config)).status, 200);
  assert.equal(fixture.state.refreshes, 1);
  const refresh = new URLSearchParams(fixture.calls.filter(({ path }) => path === "/token").at(-1)!.text);
  assert.equal(refresh.get("refresh_token"), fixture.secrets.refresh);
  assert.equal(fixture.calls.at(-1)?.headers.authorization, "Bearer " + fixture.state.access);
  assert.match(fixture.state.access, /^fixture-user:fixture-grant:/);
  assert.equal(JSON.parse(await readFile(file, "utf8")).oauth[fixture.resource].tokens.refresh_token, fixture.state.refresh);
});

test("exchange and credential storage reject whitespace, controls and non-ASCII in both tokens", async (t) => {
  const fixture = await oauthFixture(t);
  const { home, file } = await oauthHome(t);
  const app = runtime(t, home, fixture.resource);
  t.mock.method(console, "error", () => {});
  await login(app, fixture);
  const store = createCredentialStore(home);
  await store.ready;
  const before = await readFile(file, "utf8");
  const record = store.data!.oauth[fixture.resource];
  for (const invalid of ["", "has space", "ends-with-CR\r", "ends-with-LF\n", "has\r\ncontrols", "has\tcontrol", "token-é"]) {
    for (const [field, wire] of [["access", "access_token"], ["refresh", "refresh_token"]] as const) {
      fixture.state[field] = invalid;
      const prepared = await app.rpc(oauthStartRpc, { name: "managed" });
      assert.deepEqual(await app.rpc(oauthFinishRpc, { callbackUrl: callback(prepared.url, fixture).href }),
        { ok: false, detail: "exchangeFailed" });
      fixture.state[field] = fixture.secrets[field];
      await assert.rejects(store.update((data) => ({
        ...data, oauth: { [fixture.resource]: { ...record, tokens: { ...record.tokens!, [wire]: invalid } } },
      })), /^Error: credentialStoreInvalid$/);
    }
  }
  assert.equal(await readFile(file, "utf8"), before);
});

test("OAuth failures log fixed categories and resource hosts without logging fixture secrets", async (t) => {
  const fixture = await oauthFixture(t);
  const { home } = await oauthHome(t);
  const app = runtime(t, home, fixture.resource);
  const log = t.mock.method(console, "error", () => {});
  const invalid = await oauthFixture(t);
  invalid.sendLargeMetadata();
  app.setEntries(entries(invalid.resource));
  await assert.rejects(app.rpc(oauthStartRpc, { name: "managed" }), /^Error: oauthUnavailable$/);
  app.setEntries(entries(fixture.resource));

  const prepare = () => app.rpc(oauthStartRpc, { name: "managed" });
  const finish = (url: URL) => app.rpc(oauthFinishRpc, { callbackUrl: url.href });
  const wrongIssuer = callback((await prepare()).url, fixture);
  wrongIssuer.searchParams.set("iss", fixture.secrets.code);
  assert.deepEqual(await finish(wrongIssuer), { ok: false, detail: "issMismatch" });
  fixture.state.access = "Bearer injection\r\n" + fixture.secrets.access;
  assert.deepEqual(await finish(callback((await prepare()).url, fixture)), { ok: false, detail: "exchangeFailed" });
  fixture.state.access = fixture.secrets.access;
  fixture.state.exchangeError = fixture.secrets.code;
  assert.deepEqual(await finish(callback((await prepare()).url, fixture)), { ok: false, detail: "exchangeFailed" });
  fixture.state.exchangeError = undefined;

  await login(app, fixture);
  const config = await managedConfig(app);
  fixture.invalidated.add(fixture.state.access);
  fixture.state.refreshError = "invalid_grant";
  assert.equal((await useMcp(config)).status, 403);
  const lines = log.mock.calls.map(({ arguments: args }) => args);
  for (const secret of Object.values(fixture.secrets)) assert.ok(!JSON.stringify(lines).includes(secret));
  assert.deepEqual(lines, [
    ["[switchboard] oauth start failed: oauthResponseTooLarge (127.0.0.1)"],
    ["[switchboard] oauth finish failed: issMismatch (127.0.0.1)"],
    ["[switchboard] oauth exchange failed: invalidToken (127.0.0.1)"],
    ["[switchboard] oauth exchange failed: other (127.0.0.1)"],
    ["[switchboard] oauth refresh failed: invalid_grant (127.0.0.1)"],
  ]);
});

test("OAuth ignores an ID token with a different issuer during exchange and refresh", async (t) => {
  const fixture = await oauthFixture(t);
  const { home, file } = await oauthHome(t);
  const app = runtime(t, home, fixture.resource);
  const log = t.mock.method(console, "error", () => {});
  const prepared = await app.rpc(oauthStartRpc, { name: "managed" });
  const issuer = "https://fixture-private-issuer.example.test";
  const now = Math.floor(Date.now() / 1000);
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const header = encode({ alg: "RS256" });
  const claims = encode({ iss: issuer, aud: new URL(prepared.url).searchParams.get("client_id"), sub: "private-subject", iat: now, exp: now + 600 });
  fixture.state.idToken = [header, claims, Buffer.from("fixture-signature").toString("base64url")].join(".");
  const result = await app.rpc(oauthFinishRpc, { callbackUrl: callback(prepared.url, fixture).href });
  assert.deepEqual(result, { ok: true });
  const config = await managedConfig(app);
  const before = await readFile(file, "utf8");
  assert.equal((await useMcp(config)).status, 200);
  fixture.invalidated.add(fixture.state.access);
  assert.equal((await useMcp(config)).status, 200);
  assert.equal(fixture.state.refreshes, 1);
  const after = await readFile(file, "utf8");
  assert.equal(JSON.parse(after).oauth[fixture.resource].tokens.access_token, fixture.state.access);
  const status = await app.rpc(oauthStatusRpc, {});
  assert.equal(status.entries[0].state, "connected");
  for (const output of [before, after, JSON.stringify([result, status, log.mock.calls])]) {
    for (const privateValue of ["id_token", fixture.state.idToken, claims, issuer]) assert.ok(!output.includes(privateValue));
  }
  assert.equal(log.mock.callCount(), 0);
});

test("credential schema failure logs a fixed category and preserves the exchange failure result", async (t) => {
  const fixture = await oauthFixture(t);
  const { home } = await oauthHome(t);
  const store = createCredentialStore(home);
  const auth = localOAuth(t, fixture, store);
  const prepared = await auth.start("managed");
  const log = t.mock.method(console, "error", () => {});
  const update = store.update;
  t.mock.method(store, "update", (change: Parameters<typeof store.update>[0]) => update((data) => {
    const next = change(data);
    return next && { ...next, gatewayPort: 0 };
  }));
  assert.deepEqual(await auth.finish(callback(prepared.url, fixture).href), { ok: false, detail: "exchangeFailed" });
  assert.deepEqual(log.mock.calls.map(({ arguments: args }) => args), [["[switchboard] oauth exchange failed: credentialSchema (127.0.0.1)"]]);
  assert.equal(store.data?.oauth[fixture.resource], undefined);
});

test("managed launch survives restart, changes are read per request, and explicit disconnect and clear take effect", async (t) => {
  const fixture = await oauthFixture(t);
  const { home, file } = await oauthHome(t);
  const original = runtime(t, home, fixture.resource);
  await login(original, fixture);
  const config = await managedConfig(original);
  await original.cleanup();
  const restarted = runtime(t, home, fixture.resource);
  assert.deepEqual(await managedConfig(restarted), config);
  const rotated = entries(fixture.resource).map((entry) => entry.name === "managed" ? { ...entry, name: "renamed" } : entry);
  restarted.setEntries(rotated);
  assert.equal((await restarted.rpc(oauthStatusRpc, {})).entries[0].state, "connected");
  assert.equal((await useMcp(config)).status, 403);
  restarted.setEntries([staticEntry]);
  assert.equal((await restarted.rpc(oauthStatusRpc, {})).orphans.length, 1);
  restarted.setEntries(entries(fixture.resource));
  await restarted.rpc(oauthDisconnectRpc, { url: fixture.resource });
  assert.equal(fixture.revoked.length, 1);
  assert.equal((await useMcp(config)).status, 403);
  await login(restarted, fixture);
  assert.equal((await useMcp(config)).status, 200);
  await restarted.rpc(credentialsClearRpc, {});
  assert.equal(fixture.revoked.length, 2);
  assert.equal((await useMcp(config)).status, 401);
  await assert.rejects(stat(file));
  assert.deepEqual((await restarted.rpc(oauthStatusRpc, {})).orphans, []);
});

test("corrupt credentials and a gateway bind error preserve static launch entries", async (t) => {
  const fixture = await oauthFixture(t);
  const paths = await oauthHome(t);
  await mkdir(paths.directory, { recursive: true });
  await writeFile(paths.file, "not-json");
  const app = runtime(t, paths.home, fixture.resource);
  const log = t.mock.method(console, "error", () => {});
  const verifyStatic = async () => {
    const result = await app.hook({ request: baseRequest });
    assert.deepEqual(result?.mcpServers, { static: staticEntry.config });
  };
  await verifyStatic();
  assert.equal((await app.rpc(oauthStatusRpc, {})).store, "corrupt");
  assert.equal(await readFile(paths.file, "utf8"), "not-json");
  await app.rpc(credentialsClearRpc, {});
  const bind = t.mock.method(Server.prototype, "listen", () => { throw new Error(fixture.secrets.code); });
  try {
    await verifyStatic();
  } finally {
    bind.mock.restore();
  }
  assert.ok(!JSON.stringify(log.mock.calls.map((call) => call.arguments)).includes(fixture.secrets.code));
});

test("a new grant without refresh token or scope never reuses the previous authorization", async (t) => {
  const fixture = await oauthFixture(t);
  const { home, file } = await oauthHome(t);
  const app = runtime(t, home, fixture.resource);
  fixture.state.scope = "fixture:previous";
  await login(app, fixture);
  fixture.state.scope = undefined;
  fixture.state.omitRefresh = true;
  fixture.state.access = "fixture-new-user-access";
  await login(app, fixture);
  assert.equal(fixture.state.registrations, 1);
  const config = await managedConfig(app);
  fixture.invalidated.add(fixture.state.access);
  assert.equal((await useMcp(config)).status, 403);
  assert.equal(fixture.state.refreshes, 0);
  const tokens = JSON.parse(await readFile(file, "utf8")).oauth[fixture.resource].tokens;
  assert.equal(tokens.access_token, "fixture-new-user-access");
  assert.equal(tokens.refresh_token, undefined);
  assert.equal(tokens.scope, undefined);
});

test("overflowing token expiry and a non-string revocation endpoint leave existing credentials readable", async (t) => {
  const fixture = await oauthFixture(t);
  const { home, file } = await oauthHome(t);
  const app = runtime(t, home, fixture.resource);
  await login(app, fixture);
  const saved = await readFile(file, "utf8");
  fixture.state.initExpiry = Number.MAX_VALUE;
  const prepared = await app.rpc(oauthStartRpc, { name: "managed" });
  assert.deepEqual(await app.rpc(oauthFinishRpc, { callbackUrl: callback(prepared.url, fixture).href }),
    { ok: false, detail: "exchangeFailed" });
  assert.equal(await readFile(file, "utf8"), saved);
  const invalid = await oauthFixture(t, { revocationEndpoint: ["https://example.test/revoke"] });
  app.setEntries(entries(invalid.resource));
  await assert.rejects(app.rpc(oauthStartRpc, { name: "managed" }), /^Error: oauthUnavailable$/);
  assert.equal(invalid.state.registrations, 0);
  const reloaded = createCredentialStore(home);
  await reloaded.ready;
  assert.ok(reloaded.data?.oauth[fixture.resource]?.tokens);
});

for (const action of ["disconnect", "clear"] as const) {
  test(action + " aborts the open gateway stream before revocation finishes", { timeout: 2500 }, async (t) => {
    const fixture = await oauthFixture(t);
    const other = await oauthFixture(t);
    const { home } = await oauthHome(t);
    const app = runtime(t, home, fixture.resource);
    app.setEntries([...entries(fixture.resource), { ...entries(other.resource)[1], name: "other" }]);
    await login(app, fixture);
    const prepared = await app.rpc(oauthStartRpc, { name: "other" });
    assert.deepEqual(await app.rpc(oauthFinishRpc, { callbackUrl: callback(prepared.url, other).href }), { ok: true });
    const config = await managedConfig(app);
    const upstreamClosed = fixture.waitForStreamClose();
    const otherClosed = other.waitForStreamClose();
    const otherConfig = await managedConfig(app, "other");
    const response = await fetch(config.url, { headers: config.headers });
    const reader = response.body!.getReader();
    const otherResponse = await fetch(otherConfig.url, { headers: otherConfig.headers });
    const otherReader = otherResponse.body!.getReader();
    assert.match(Buffer.from((await reader.read()).value!).toString("utf8"), /stream started/);
    assert.match(Buffer.from((await otherReader.read()).value!).toString("utf8"), /stream started/);
    const revoke = fixture.pauseNext("/revoke");
    const operation = action === "disconnect" ? app.rpc(oauthDisconnectRpc, { url: fixture.resource }) : app.rpc(credentialsClearRpc, {});
    try {
      await revoke.arrived;
      assert.equal(await Promise.race([upstreamClosed.then(() => true), delay(250, false)]), true);
      await assert.rejects(reader.read());
      if (action === "clear") {
        await otherClosed;
        await assert.rejects(otherReader.read());
      } else {
        assert.equal(await Promise.race([otherClosed.then(() => true), delay(50, false)]), false);
        await otherReader.cancel();
      }
    } finally {
      revoke.release();
      await operation;
    }
  });
}

function localOAuth(t: TestContext, fixture: Fixture, store: ReturnType<typeof createCredentialStore>) {
  const auth = createOAuth(store, async () => switchboardSettings.schema.parse({ servers: entries(fixture.resource) }),
    async () => "http://127.0.0.1:43101");
  t.after(() => auth.stop());
  return auth;
}

test("disconnect removes the current record even if a late 401 or 403 marks it rejected during revocation", async (t) => {
  const fixture = await oauthFixture(t);
  const { home } = await oauthHome(t);
  const store = createCredentialStore(home);
  const auth = localOAuth(t, fixture, store);
  const prepared = await auth.start("managed");
  assert.deepEqual(await auth.finish(callback(prepared.url, fixture).href), { ok: true });
  const revoke = fixture.pauseNext("/revoke");
  const operation = auth.disconnect(fixture.resource);
  await revoke.arrived;
  try {
    await auth.markRejected(fixture.resource, fixture.secrets.access);
  } finally {
    revoke.release();
    await operation;
  }
  assert.equal(store.data?.oauth[fixture.resource], undefined);
});

test("disconnect RPC reports a fixed error if atomic local removal fails", async (t) => {
  const fixture = await oauthFixture(t);
  const { home, file } = await oauthHome(t);
  const app = runtime(t, home, fixture.resource);
  await login(app, fixture);
  await rename(file, file + ".backup");
  try {
    await mkdir(file);
    await assert.rejects(app.rpc(oauthDisconnectRpc, { url: fixture.resource }), /^Error: oauthUnavailable$/);
  } finally {
    await rmdir(file);
    await rename(file + ".backup", file);
  }
  assert.equal(fixture.revoked.length, 1);
});

test("explicit invalid_client challenges recover on both refresh and authorization-code exchange", async (t) => {
  const fixture = await oauthFixture(t);
  const { home } = await oauthHome(t);
  const app = runtime(t, home, fixture.resource);
  await login(app, fixture);
  const config = await managedConfig(app);
  fixture.invalidated.add(fixture.state.access);
  fixture.state.challenge = 'Basic realm="invalid_client"';
  assert.equal((await useMcp(config)).status, 502);
  assert.equal((await app.rpc(oauthStatusRpc, {})).entries[0].state, "connected");
  fixture.state.challenge = 'Basic realm="token", Bearer error="invalid_client"';
  assert.equal((await useMcp(config)).status, 403);
  assert.equal((await app.rpc(oauthStatusRpc, {})).entries[0].state, "needsRelogin");
  fixture.state.challenge = undefined;
  fixture.invalidated.clear();
  await login(app, fixture);
  assert.equal(fixture.state.registrations, 2);
  const reused = await app.rpc(oauthStartRpc, { name: "managed" });
  fixture.state.challenge = 'Basic error="invalid_client"';
  assert.deepEqual(await app.rpc(oauthFinishRpc, { callbackUrl: callback(reused.url, fixture).href }),
    { ok: false, detail: "exchangeFailed" });
  assert.equal(fixture.state.registrations, 3);
  assert.ok((await app.rpc(oauthStatusRpc, {})).entries[0].pending);
});

test("a Basic challenge without an error leaves refresh retryable until the JSON body says invalid_client", async (t) => {
  const fixture = await oauthFixture(t);
  const { home, file } = await oauthHome(t);
  const app = runtime(t, home, fixture.resource);
  await login(app, fixture);
  const config = await managedConfig(app);
  fixture.invalidated.add(fixture.state.access);
  fixture.state.challenge = 'Basic realm="token"';
  fixture.state.challengeBody = { error_description: "invalid_client" };
  assert.equal((await useMcp(config)).status, 502);
  assert.equal((await app.rpc(oauthStatusRpc, {})).entries[0].state, "connected");
  fixture.state.challenge = 'Bearer error="invalid_token"';
  fixture.state.challengeBody = { error: "invalid_client" };
  assert.equal((await useMcp(config)).status, 502);
  fixture.state.challenge = 'Basic realm="token"';
  fixture.state.challengeBody = { error: "invalid_client", padding: "x".repeat(1024 * 1024) };
  assert.equal((await useMcp(config)).status, 502);
  assert.equal((await app.rpc(oauthStatusRpc, {})).entries[0].state, "connected");
  fixture.state.challengeBody = { error: "invalid_client", error_description: fixture.secrets.refresh };
  assert.equal((await useMcp(config)).status, 403);
  assert.equal((await app.rpc(oauthStatusRpc, {})).entries[0].state, "needsRelogin");
  assert.equal(JSON.parse(await readFile(file, "utf8")).oauth[fixture.resource].clientInvalid, true);
  assert.equal((await useMcp(config)).status, 403);
  assert.equal(fixture.state.refreshes, 4);
});

test("a Basic challenge with JSON invalid_client re-registers during authorization-code exchange", async (t) => {
  const fixture = await oauthFixture(t);
  const { home } = await oauthHome(t);
  const app = runtime(t, home, fixture.resource);
  await login(app, fixture);
  const reused = await app.rpc(oauthStartRpc, { name: "managed" });
  fixture.state.challenge = 'Basic realm="token"';
  fixture.state.challengeBody = { error: "invalid_client", error_description: fixture.secrets.code };
  assert.deepEqual(await app.rpc(oauthFinishRpc, { callbackUrl: callback(reused.url, fixture).href }),
    { ok: false, detail: "exchangeFailed" });
  assert.equal(fixture.state.registrations, 2);
  const fresh = (await app.rpc(oauthStatusRpc, {})).entries[0].pending;
  assert.ok(fresh);
  assert.notEqual(new URL(fresh.url).searchParams.get("state"), new URL(reused.url).searchParams.get("state"));
});

test("unavailable settings hide all orphan authorizations until a successful read", async (t) => {
  const fixture = await oauthFixture(t);
  const { home } = await oauthHome(t);
  const app = runtime(t, home, fixture.resource);
  await login(app, fixture);
  for (const failure of ["invalid", "throw"] as const) {
    app.setReadFailure(failure);
    const status = await app.rpc(oauthStatusRpc, {});
    assert.deepEqual(status.orphans, []);
    assert.equal(Reflect.get(status, "settings"), "unavailable");
  }
  app.setReadFailure();
  assert.equal((await app.rpc(oauthStatusRpc, {})).entries[0].state, "connected");
  app.setEntries([]);
  assert.deepEqual((await app.rpc(oauthStatusRpc, {})).orphans, [{ url: fixture.resource, issuer: fixture.issuer }]);
});

test("a 120-second token is reused until half its lifetime, then refresh preserves omitted grant fields", async (t) => {
  const fixture = await oauthFixture(t);
  const { home, file } = await oauthHome(t);
  const app = runtime(t, home, fixture.resource);
  fixture.state.initExpiry = 120;
  fixture.state.scope = "fixture:current";
  await login(app, fixture);
  const config = await managedConfig(app);
  for (let count = 0; count < 2; count++) assert.equal((await useMcp(config)).status, 200);
  assert.equal(fixture.state.refreshes, 0);
  fixture.state.omitRefresh = true;
  fixture.state.scope = undefined;
  const now = Date.now();
  t.mock.method(Date, "now", () => now + 61_000);
  assert.equal((await useMcp(config)).status, 200);
  assert.equal(fixture.state.refreshes, 1);
  const tokens = JSON.parse(await readFile(file, "utf8")).oauth[fixture.resource].tokens;
  assert.equal(tokens.refresh_token, fixture.secrets.refresh);
  assert.equal(tokens.scope, "fixture:current");
});

test("callback rejects declared and chunked GET bodies before consuming a valid state", { timeout: 2500 }, async (t) => {
  const fixture = await oauthFixture(t);
  const { home } = await oauthHome(t);
  const app = runtime(t, home, fixture.resource);
  const prepared = await app.rpc(oauthStartRpc, { name: "managed" });
  const url = callback(prepared.url, fixture);
  for (const headers of [{ "Content-Length": "1" }, { "Transfer-Encoding": "chunked" }]) {
    const result = await new Promise<number | undefined>((resolve, reject) => {
      // Send headers alone. The callback must respond without waiting for the body.
      const outgoing = request(url.href, { headers }, (response) => {
        response.resume();
        resolve(response.statusCode);
      });
      outgoing.on("error", reject);
      outgoing.setTimeout(250, () => { outgoing.destroy(); reject(new Error("callback waited for body")); });
      outgoing.flushHeaders();
    });
    assert.equal(result, 400);
  }
  assert.equal(fixture.state.exchanges, 0);
  assert.equal((await fetch(url)).status, 200);
});

test("start and status identify the actual authorization page across different hosts", async (t) => {
  const fixture = await oauthFixture(t, { authorizationHost: "localhost" });
  const { home } = await oauthHome(t);
  const app = runtime(t, home, fixture.resource);
  const prepared = await app.rpc(oauthStartRpc, { name: "managed" });
  assert.equal(new URL(prepared.url).hostname, "localhost");
  assert.equal(Reflect.get(prepared, "authorizationOrigin"), new URL(prepared.url).origin);
  const info = (await app.rpc(oauthStatusRpc, {})).entries[0];
  assert.ok(info.pending);
  assert.equal(Reflect.get(info.pending, "authorizationOrigin"), new URL(prepared.url).origin);
  assert.equal(info.crossDomain, true);
});

test("stop waits for in-flight exchange, disconnect, and queued credential writes", { timeout: 4000 }, async (t) => {
  const first = await oauthFixture(t);
  const second = await oauthFixture(t);
  const { home, file } = await oauthHome(t);
  const store = createCredentialStore(home);
  const values = switchboardSettings.schema.parse({
    servers: [entries(first.resource)[1], { ...entries(second.resource)[1], name: "second" }],
  });
  const auth = createOAuth(store, async () => values, async () => "http://127.0.0.1:43101");
  const connected = await auth.start("second");
  assert.deepEqual(await auth.finish(callback(connected.url, second).href), { ok: true });
  const prepared = await auth.start("managed");
  const token = first.pauseNext("/token");
  const revoke = second.pauseNext("/revoke");
  const exchange = auth.finish(callback(prepared.url, first).href);
  const disconnect = auth.disconnect(second.resource);
  await Promise.all([token.arrived, revoke.arrived]);
  const write = store.update((data) => ({ ...data, gatewayPort: 43101 }));
  const stopped = auth.stop();
  try {
    assert.equal(await Promise.race([stopped.then(() => true), delay(50, false)]), false);
    token.release();
    await exchange;
    assert.equal(await Promise.race([stopped.then(() => true), delay(50, false)]), false);
  } finally {
    token.release();
    revoke.release();
    await Promise.all([stopped, exchange, disconnect, write]);
  }
  assert.equal(store.data?.oauth[second.resource], undefined);
  assert.ok(store.data?.oauth[first.resource]?.tokens);
  assert.equal(JSON.parse(await readFile(file, "utf8")).gatewayPort, 43101);
});

test("stop waits for credential writes even without OAuth requests in flight", async (t) => {
  const { home, file } = await oauthHome(t);
  const store = createCredentialStore(home);
  const auth = createOAuth(store, async () => undefined, async () => "http://127.0.0.1:43101");
  let written = false;
  const write = store.update((data) => ({ ...data, gatewayPort: 43101 })).then(() => { written = true; });
  try {
    await auth.stop();
    assert.equal(written, true);
    assert.equal(JSON.parse(await readFile(file, "utf8")).gatewayPort, 43101);
  } finally {
    await write;
  }
});

test("stop quits waiting after one 1.5-second budget for a stalled exchange", { timeout: 4000 }, async (t) => {
  const fixture = await oauthFixture(t);
  const { home } = await oauthHome(t);
  const auth = localOAuth(t, fixture, createCredentialStore(home));
  const prepared = await auth.start("managed");
  const token = fixture.pauseNext("/token");
  const exchange = auth.finish(callback(prepared.url, fixture).href);
  await token.arrived;
  const started = performance.now();
  try {
    await auth.stop();
    const elapsed = performance.now() - started;
    assert.ok(elapsed >= 1400 && elapsed < 2400, "stop should grant a single bounded wait");
  } finally {
    token.release();
    await exchange;
  }
});

test("managed injection follows selected providers without an additional OAuth gate", async (t) => {
  const fixture = await oauthFixture(t);
  const { home } = await oauthHome(t);
  const app = runtime(t, home, fixture.resource);
  await login(app, fixture);
  for (const provider of ["codex", "better-paseo-antigravity"]) {
    const result = await app.hook({ request: { ...baseRequest, provider } });
    assert.equal(result?.mcpServers.managed?.type, "http");
  }
  assert.equal(await app.hook({ request: { ...baseRequest, provider: "unselected" } }), undefined);
});
