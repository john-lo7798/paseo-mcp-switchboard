import assert from "node:assert/strict";
import { mkdir, readFile, stat, writeFile, rename, rmdir } from "node:fs/promises";
import { Server } from "node:http";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { credentialsClearRpc, oauthDisconnectRpc, oauthStatusRpc } from "../shared/oauth-contracts.ts";
import { switchboardSettings } from "../shared/switchboard.ts";
import { oauthFixture, oauthHome } from "./fixtures/oauth.ts";
import { createOAuth } from "./oauth.ts";
import { createCredentialStore } from "./store.ts";
import { baseRequest, callback, entries, localOAuth, login, managedConfig, runtime, staticEntry, useMcp } from "./fixtures/oauth-runtime.ts";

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
  assert.equal((await useMcp(config)).status, 200);
  restarted.setEntries([staticEntry]);
  assert.equal((await useMcp(config)).status, 403);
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

test("stop waits for in-flight exchange, disconnect, and queued credential writes", { timeout: 4000 }, async (t) => {
  const first = await oauthFixture(t);
  const second = await oauthFixture(t);
  const { home, file } = await oauthHome(t);
  const store = createCredentialStore(home);
  const values = switchboardSettings.schema.parse({
    servers: [entries(first.resource)[1], { ...entries(second.resource)[1], id: "second", name: "second" }],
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
