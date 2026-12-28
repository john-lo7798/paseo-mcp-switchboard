import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { exportRpc } from "../shared/connection-contracts.ts";
import { credentialsClearRpc, oauthDisconnectRpc, oauthFinishRpc, oauthStartRpc, oauthStatusRpc } from "../shared/oauth-contracts.ts";
import { oauthFixture, oauthHome } from "./fixtures/oauth.ts";
import { callback, entries, login, managedConfig, runtime, useMcp } from "./fixtures/oauth-runtime.ts";

test("forwards only allowed headers, single-flights a 401 refresh, and respects the cooldown", async (t) => {
  const fixture = await oauthFixture(t);
  const { home, file } = await oauthHome(t);
  const app = runtime(t, home, fixture.resource);
  await login(app, fixture);
  const config = await managedConfig(app);
  assert.equal(config.alwaysLoad, true);
  assert.match(config.headers?.Authorization ?? "", /^Bearer [\da-f]{64}$/);
  const forwarded = () => fixture.calls.filter(({ path }) => path === "/workspace/mcp").length;
  const before = forwarded();
  const bodyTooLarge = fetch(config.url, { method: "POST", headers: config.headers, body: Buffer.alloc(5 * 1024 * 1024 + 1) });
  if (process.platform === "win32") {
    // Windows may reset the connection before the client reads the 413.
    const status = await bodyTooLarge.then((response) => response.status, () => "reset");
    assert.ok(status === 413 || status === "reset", String(status));
  } else {
    assert.equal((await bodyTooLarge).status, 413);
  }
  assert.equal(forwarded(), before);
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

test("renaming preserves the OAuth gateway route and deleting and recreating retires it", async (t) => {
  const fixture = await oauthFixture(t);
  const { home } = await oauthHome(t);
  const app = runtime(t, home, fixture.resource);
  await login(app, fixture);
  const original = await managedConfig(app);
  const entry = { ...entries(fixture.resource)[1], id: "managed", name: "renamed" };
  app.setEntries([entry]);
  const renamed = await managedConfig(app, "renamed");
  assert.equal(renamed.url, original.url);
  assert.equal(renamed.headers?.Authorization, original.headers?.Authorization);
  assert.equal((await useMcp(original)).status, 200);

  app.setEntries([]);
  assert.equal((await useMcp(original)).status, 403);
  app.setEntries([{ ...entry, id: "replacement" }]);
  const replacement = await managedConfig(app, "renamed");
  assert.equal(new URL(replacement.url).pathname, "/mcp/replacement/fixture-agent");
  assert.equal((await useMcp(original)).status, 403);
  assert.equal((await useMcp({ ...replacement, headers: original.headers })).status, 401);
  assert.equal((await useMcp(replacement)).status, 200);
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
  const exported = await app.rpc(exportRpc, { format: "claude", serverIds: ["static", "managed"] });
  assert.deepEqual(JSON.parse(exported.text).mcpServers.managed, { type: "http", url: fixture.resource });
  assert.deepEqual(exported.notes, [{ name: "managed", note: "exportOAuthClaude" }]);
  assert.equal(exported.containsSecrets, false);
  const visible = JSON.stringify([probe, config, exported, rejected, await app.rpc(oauthStatusRpc, {}), log.mock.calls]);
  for (const secret of Object.values(fixture.secrets)) assert.ok(!visible.includes(secret));
  assert.deepEqual(log.mock.calls.map(({ arguments: args }) => args), [["[switchboard] oauth exchange failed: unsupportedOperation (127.0.0.1)"]]);
});

test("OAuth probe tells an upstream 502 apart from an unreachable upstream", async (t) => {
  const fixture = await oauthFixture(t);
  const { home } = await oauthHome(t);
  const app = runtime(t, home, fixture.resource);
  await login(app, fixture);
  const fixtureFetch = fetch;
  let reachable = true;
  t.mock.method(globalThis, "fetch", async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    if (String(input) !== fixture.resource) return fixtureFetch(input, init);
    if (!reachable) throw new TypeError("fetch failed");
    return new Response(null, { status: 502, headers: { "X-Switchboard-Gateway-Error": "unreachable" } });
  });
  const { ms: _upstreamMs, ...upstream } = (await app.probe())[0];
  assert.deepEqual(upstream, { ok: false, stage: "connect", message: "probeHttpError", status: 502 });
  reachable = false;
  const { ms: _networkMs, ...network } = (await app.probe())[0];
  assert.deepEqual(network, { ok: false, stage: "connect", message: "probeConnectFailed" });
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

for (const action of ["disconnect", "clear"] as const) {
  test(action + " aborts the open gateway stream before revocation finishes", { timeout: 2500 }, async (t) => {
    const fixture = await oauthFixture(t);
    const other = await oauthFixture(t);
    const { home } = await oauthHome(t);
    const app = runtime(t, home, fixture.resource);
    app.setEntries([...entries(fixture.resource), { ...entries(other.resource)[1], id: "other", name: "other" }]);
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
