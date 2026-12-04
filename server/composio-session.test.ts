import assert from "node:assert/strict";
import { readFile, stat } from "node:fs/promises";
import { test } from "node:test";
import {
  composioAccountsRpc, composioConnectRpc, composioKeyRpc, composioLogoutRpc, composioStartRpc, composioStatusRpc, composioToolkitsRpc,
} from "../shared/composio-contracts.ts";
import { credentialsClearRpc } from "../shared/oauth-contracts.ts";
import { isComposioUrl } from "./composio-url.ts";
import { composioFixture } from "./fixtures/composio.ts";
import { oauthHome } from "./fixtures/oauth.ts";
import { gate, gateway, runtime, send, staticEntry } from "./fixtures/composio-runtime.ts";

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
