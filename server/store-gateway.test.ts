import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { mkdir, readFile, stat, symlink, unlink, writeFile } from "node:fs/promises";
import { createServer, request, Server } from "node:http";
import { join } from "node:path";
import { test } from "node:test";
import { oauthHome } from "./fixtures/oauth.ts";
import { createGateway } from "./gateway.ts";
import { createOAuth } from "./oauth.ts";
import { createCredentialStore, type CredentialStore } from "./store.ts";

function gatewayFor(store: CredentialStore) {
  const settings = async () => undefined;
  const manager = createOAuth(store, settings, (): Promise<string> => gateway.ensureListening());
  const gateway = createGateway(store, manager, settings);
  return gateway;
}

test("credential writes are serialized and retain restrictive POSIX modes", async (t) => {
  const paths = await oauthHome(t);
  const store = createCredentialStore(paths.home);
  await store.ready;
  assert.ok(store.data);
  const expectedSecret = store.data.secret;
  await Promise.all([
    store.update((data) => ({ ...data, gatewayPort: 33333 })),
    store.update((data) => ({ ...data, gatewayPort: data.gatewayPort! + 1 })),
  ]);
  assert.equal(JSON.parse(await readFile(paths.file, "utf8")).gatewayPort, 33334);
  if (process.platform !== "win32") {
    assert.equal((await stat(paths.directory)).mode & 0o777, 0o700);
    assert.equal((await stat(paths.file)).mode & 0o777, 0o600);
  }
  const after = createCredentialStore(paths.home);
  await after.ready;
  assert.equal(after.data?.secret, expectedSecret);
});

test("corrupt and oversized credential files stay unchanged until explicitly cleared", async (t) => {
  const paths = await oauthHome(t);
  await mkdir(paths.directory, { recursive: true });
  for (const content of ["broken-json", "x".repeat(1024 * 1024 + 1)]) {
    await writeFile(paths.file, content);
    const store = createCredentialStore(paths.home);
    await store.ready;
    assert.equal(store.data, undefined);
    await assert.rejects(store.update((data) => data), /credentialStoreCorrupt/);
    assert.equal(await readFile(paths.file, "utf8"), content);
  }
  const corrupt = createCredentialStore(paths.home);
  await corrupt.clear();
  assert.ok(corrupt.data?.secret);
  await assert.rejects(stat(paths.file));
});

test("refuses a symlinked credential file and clear leaves its target alone", {
  skip: process.platform === "win32",
}, async (t) => {
  const paths = await oauthHome(t);
  const target = join(paths.home, "target");
  try {
    await mkdir(paths.directory, { recursive: true });
    await writeFile(target, "fixture untouched");
    await symlink(target, paths.file);
    const store = createCredentialStore(paths.home);
    await store.ready;
    assert.equal(store.data, undefined);
    await store.clear();
    assert.equal(await readFile(target, "utf8"), "fixture untouched");
  } finally {
    await unlink(target);
  }
});

test("guards Host, Origin, bearer and method without challenging agy metadata probes", async (t) => {
  const { home } = await oauthHome(t);
  const store = createCredentialStore(home);
  const gateway = gatewayFor(store);
  t.after(gateway.close);
  const origin = await gateway.ensureListening();
  const url = origin + "/mcp/test/probe";
  const key = Buffer.from(store.data!.secret, "hex");
  const valid = "Bearer " + createHmac("sha256", key).update(JSON.stringify(["mcp", "test", "probe"])).digest("hex");
  const legacy = "Bearer " + createHmac("sha256", key).update("probe").digest("hex");
  const wrongHost = await new Promise<number | undefined>((resolve, reject) => {
    const outgoing = request(url, { headers: { Host: "wrong.test" } }, (response) => {
      response.resume();
      resolve(response.statusCode);
    });
    outgoing.on("error", reject).end();
  });
  assert.equal(wrongHost, 403);
  assert.equal((await fetch(url, { headers: { Origin: "https://other.test" } })).status, 403);
  assert.equal((await fetch(url)).status, 401);
  assert.equal((await fetch(url, { headers: { Authorization: "Bearer " + "a".repeat(64) } })).status, 401);
  assert.equal((await fetch(url, { headers: { Authorization: legacy } })).status, 401);
  assert.equal((await fetch(url, { method: "PUT", headers: { Authorization: valid } })).status, 405);
  for (const path of ["/.well-known/oauth-protected-resource/mcp", "/.well-known/oauth-protected-resource"]) {
    const response = await fetch(origin + path);
    assert.equal(response.status, 404);
    assert.equal(response.headers.has("WWW-Authenticate"), false);
  }
});

test("bind failure is retryable, reload retains the port and occupied port rotates the secret", async (t) => {
  const { home } = await oauthHome(t);
  const store = createCredentialStore(home);
  const gateway = gatewayFor(store);
  t.after(gateway.close);
  const rejection = t.mock.method(Server.prototype, "listen", () => { throw new Error("fixtureBindFailure"); });
  try {
    await assert.rejects(gateway.ensureListening(), /fixtureBindFailure/);
  } finally {
    rejection.mock.restore();
  }
  const origin = await gateway.ensureListening();
  const secret = store.data!.secret;
  const port = gateway.port!;
  gateway.close();
  const reloaded = createCredentialStore(home);
  const next = gatewayFor(reloaded);
  assert.equal(await next.ensureListening(), origin);
  assert.equal(reloaded.data?.secret, secret);
  next.close();
  const occupant = createServer();
  await new Promise<void>((resolve) => occupant.listen(port, "127.0.0.1", resolve));
  t.after(() => new Promise<void>((resolve) => occupant.close(() => resolve())));
  const blockedStore = createCredentialStore(home);
  const fallback = gatewayFor(blockedStore);
  t.after(fallback.close);
  const alternate = await fallback.ensureListening();
  assert.notEqual(alternate, origin);
  assert.notEqual(blockedStore.data?.secret, secret);
  const old = createHmac("sha256", Buffer.from(secret, "hex")).update("probe").digest("hex");
  assert.equal((await fetch(alternate + "/mcp/test/probe", { headers: { Authorization: "Bearer " + old } })).status, 401);
});

test("invalid credential updates cannot replace the healthy in-memory or on-disk store", async (t) => {
  const { home, file } = await oauthHome(t);
  const store = createCredentialStore(home);
  await store.update((data) => ({ ...data, gatewayPort: 43101 }));
  const original = store.data;
  const bytes = await readFile(file, "utf8");
  for (const [expires_at, revocation_endpoint] of [
    [Infinity, "https://example.test/revoke"], [0, ["https://example.test/revoke"]],
  ] as const) {
    await assert.rejects(store.update((data) => ({
      ...data,
      oauth: { "https://example.test/mcp": {
        as: { issuer: "https://example.test", token_endpoint: "https://example.test/token", revocation_endpoint: revocation_endpoint as string },
        client: { auth_method: "none", client_id: "fixture-client", redirect_uri: "http://127.0.0.1:43101/oauth/callback/test" },
        tokens: { access_token: "fixture-access", expires_at },
        updatedAt: new Date().toISOString(),
      } },
    })), /^Error: credentialStoreInvalid$/);
    assert.equal(store.data, original);
    assert.equal(await readFile(file, "utf8"), bytes);
  }
  await store.update((data) => ({ ...data, gatewayPort: 43102 }));
  assert.equal(store.data?.gatewayPort, 43102);
});
