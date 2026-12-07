import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { URL } from "node:url";
import { composioStatusRpc } from "../shared/composio-contracts.ts";
import { oauthStatusRpc } from "../shared/oauth-contracts.ts";
import { switchboardSettings } from "../shared/switchboard.ts";
import { gateway, runtime, send } from "./fixtures/composio-runtime.ts";
import { composioFixture } from "./fixtures/composio.ts";
import { oauthFixture, oauthHome } from "./fixtures/oauth.ts";
import { createCredentialStore } from "./store.ts";

const { version, values } = JSON.parse(await readFile(new URL("./fixtures/settings-v1.json", import.meta.url), "utf8"));
const { migrate, schema } = switchboardSettings;
assert.ok(migrate);

test("v1 migration copies names to IDs without mutating the original settings and is repeatable", async () => {
  assert.equal(switchboardSettings.version, 2);
  const original = structuredClone(values);
  const migrated = await migrate(values, version);
  assert.deepEqual(schema.parse(migrated), {
    ...original, servers: original.servers.map((entry: { name: string }) => ({ ...entry, id: entry.name })), profiles: [],
    providerProfileDefaults: {},
  });
  assert.deepEqual(await migrate(migrated, version), migrated);
  assert.deepEqual(await migrate(migrated, 2), migrated);
  assert.deepEqual(await migrate(values, version), migrated);
  assert.deepEqual(values, original);
});

test("v0.9 settings can be opened at version 2 and saved without Agent config bindings", async () => {
  const old = {
    providers: ["codex"], servers: [],
    profiles: [{ id: "p1", name: "Light", disabled: [] }],
    agentConfigBindings: { review: "p1" },
    providerProfileDefaults: { codex: "p1" },
  };
  assert.equal(switchboardSettings.version, 2);
  const opened = schema.parse(await migrate(JSON.parse(JSON.stringify(old)), 2));
  assert.equal(Object.hasOwn(opened, "agentConfigBindings"), false);
  const saved = JSON.parse(JSON.stringify(schema.parse(opened)));
  assert.deepEqual(saved.profiles, old.profiles);
  assert.deepEqual(saved.providerProfileDefaults, old.providerProfileDefaults);
  assert.equal(Object.hasOwn(saved, "agentConfigBindings"), false);
});

test("v1 migration leaves malformed settings visible to validation", async () => {
  const invalid = {
    ...values,
    servers: [
      { ...values.servers[0], name: "invalid/name", enabled: "true" },
      { ...values.servers[1], name: "invalid.name" },
      { ...values.servers[2], id: "" },
      null,
    ],
  };
  const migrated = await migrate(invalid, version);
  assert.deepEqual(migrated, { ...invalid, servers: [
    { ...invalid.servers[0], id: invalid.servers[0].name },
    { ...invalid.servers[1], id: invalid.servers[1].name },
    invalid.servers[2],
    null,
  ] });
  assert.equal(schema.safeParse(migrated).success, false);
  const nonArray = { ...values, servers: "invalid" };
  assert.deepEqual(await migrate(nonArray, version), nonArray);
  assert.equal(schema.safeParse(nonArray).success, false);
});

test("v1 migration preserves a 1,025-character server name as its ID", async () => {
  const name = "a".repeat(1025);
  const entry = { ...values.servers[0], name };
  const migrated = await migrate({ ...values, servers: [entry] }, version);
  assert.deepEqual(schema.parse(migrated).servers, [{ ...entry, id: name }]);
});

test("v2 validates the server ID format and uniqueness independently of names", async () => {
  const { servers: [first, second] } = schema.parse(await migrate(values, version));
  for (const id of [undefined, "", "path/segment", "space here"]) {
    const result = schema.safeParse({ servers: [{ ...first, id }] });
    assert.deepEqual(result.error?.issues[0].path, ["servers", 0, "id"]);
  }
  assert.equal(schema.safeParse({ servers: [{ ...first, id: "a".repeat(1024) }] }).success, true);
  const duplicate = schema.safeParse({ servers: [first, { ...second, id: first.id }] });
  assert.deepEqual(duplicate.error?.issues.map(({ path, message }) => ({ path, message })), [
    { path: ["servers", 1, "id"], message: "duplicateId" },
  ]);
});

test("migrated settings reuse persisted OAuth and Composio credentials", async (t) => {
  const composio = composioFixture(t);
  const fixture = await oauthFixture(t);
  const { home, file } = await oauthHome(t);
  const oldSettings = structuredClone(values);
  oldSettings.servers[2].config.url = fixture.resource;
  const store = createCredentialStore(home);
  await store.update((data) => ({
    ...data,
    oauth: {
      [fixture.resource]: {
        as: { issuer: fixture.issuer, token_endpoint: new URL("/token", fixture.issuer).href },
        client: { client_id: "fixture-client", auth_method: "none", redirect_uri: "http://127.0.0.1:43101/oauth/callback" },
        tokens: { access_token: fixture.secrets.access, refresh_token: fixture.secrets.refresh },
        updatedAt: new Date().toISOString(),
      },
    },
    composio: { mode: "project", userId: "fixture-user", apiKey: composio.secrets.project,
      session: { id: "1", mcpUrl: composio.mcpUrl(1) } },
  }));
  const before = JSON.parse(await readFile(file, "utf8"));
  const app = runtime(t, home);
  app.setValues(schema.parse(await migrate(oldSettings, version)));
  const oauth = await app.rpc(oauthStatusRpc, {});
  assert.deepEqual(oauth.entries.map(({ name, state, url }) => ({ name, state, url })), [
    { name: "Managed", state: "connected", url: fixture.resource },
  ]);
  assert.equal((await app.rpc(composioStatusRpc, {})).state, "connected");
  for (const name of ["Managed", "tool-router"]) {
    assert.equal((await send(await gateway(app, name))).status, 200);
  }
  const after = JSON.parse(await readFile(file, "utf8"));
  assert.deepEqual(after.oauth, before.oauth);
  assert.deepEqual(after.composio, before.composio);
  assert.ok(!JSON.stringify(oauth).includes(fixture.secrets.access));
});
