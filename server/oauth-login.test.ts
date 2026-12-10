import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { request } from "node:http";
import { test } from "node:test";
import { oauthFinishRpc, oauthStartRpc, oauthStatusRpc } from "../shared/oauth-contracts.ts";
import { switchboardSettings } from "../shared/switchboard.ts";
import { oauthFixture, oauthHome } from "./fixtures/oauth.ts";
import { parseOAuthCallback } from "./oauth.ts";
import { createCredentialStore } from "./store.ts";
import { callback, entries, localOAuth, login, managedConfig, runtime, staticEntry, useMcp } from "./fixtures/oauth-runtime.ts";

test("OAuth settings use version two, normalize HTTPS URLs, and allow loopback HTTP only", () => {
  const schema = switchboardSettings.schema;
  assert.equal(switchboardSettings.version, 2);
  const valid = schema.parse({ servers: entries("https://mcp.example.com/stream/") });
  assert.deepEqual(valid.servers[1], entries("https://mcp.example.com/stream")[1]);
  for (const host of ["localhost", "127.0.0.1"]) {
    assert.equal(schema.safeParse({ servers: entries("http://" + host + ":9100/mcp") }).success, true);
  }
  assert.equal(schema.safeParse({ servers: entries("http://mcp.example.com/stream") }).success, false);
  assert.equal(schema.safeParse({ servers: [{ ...staticEntry, auth: "oauth" }] }).success, false);
  assert.equal(schema.safeParse({ servers: [{ id: "legacy", name: "legacy", enabled: true, auth: "oauth", config: {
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

test("starts OAuth when dynamic client registration returns HTTP 200", async (t) => {
  const fixture = await oauthFixture(t, { registrationStatus: 200 });
  const { home } = await oauthHome(t);
  const app = runtime(t, home, fixture.resource);
  const prepared = await app.rpc(oauthStartRpc, { name: "managed" });
  assert.equal(new URL(prepared.url).searchParams.get("client_id"), "fixture-client-1");
  assert.equal((await app.rpc(oauthStatusRpc, {})).entries[0].pending?.url, prepared.url);
});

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
