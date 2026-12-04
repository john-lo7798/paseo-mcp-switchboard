import assert from "node:assert/strict";
import { Server } from "node:net";
import { test, type TestContext } from "node:test";
import type { RpcInput } from "@getpaseo/plugin";
import { sessionMcpRpc } from "../shared/session-mcp-contracts.ts";
import { isOAuthEntry, switchboardSettings, type SwitchboardValues } from "../shared/switchboard.ts";
import { baseRequest, entries, staticEntry } from "./fixtures/oauth-runtime.ts";
import { oauthHome } from "./fixtures/oauth.ts";
import { startPlugin } from "./fixtures/plugin.ts";
import { SessionMcpRecords } from "./session-mcp.ts";
import { createCredentialStore } from "./store.ts";

const provider = "fixture-provider";
const request = { ...baseRequest, provider };
const input = { agentId: request.agentId, provider };
const oauthUrl = "https://oauth.example.test/mcp";
const defaultValues = { providers: [provider], servers: [staticEntry] };

async function fixture(t: TestContext, initial: unknown = defaultValues) {
  const { home } = await oauthHome(t);
  let values = switchboardSettings.schema.parse(initial);
  const app = startPlugin(home, async () => ({ status: "ready", revision: "saved", values }));
  t.after(app.cleanup);
  return {
    ...app,
    setValues(next: SwitchboardValues) { values = switchboardSettings.schema.parse(next); },
    session: (query: RpcInput<typeof sessionMcpRpc> = input) => app.rpc(sessionMcpRpc, query),
    open: (overrides: Partial<typeof request> = {}) => app.hook({ request: { ...request, ...overrides } }),
  };
}

test("retains the 50 latest agents, moves replaced records to the end, and clears on stop", async (t) => {
  const app = await fixture(t);
  for (let i = 0; i < 50; i++) await app.open({ agentId: `agent-${i}`, reason: "create" });
  await app.open({ agentId: "agent-0", reason: "refresh" });
  await app.open({ agentId: "agent-50", reason: "create" });
  assert.equal((await app.session({ agentId: "agent-1" })).record, null);
  assert.equal((await app.session({ agentId: "agent-0" })).record?.openReason, "refresh");
  for (let i = 2; i <= 50; i++) assert.ok((await app.session({ agentId: `agent-${i}` })).record);
  await app.cleanup();
  assert.equal((await app.session({ agentId: "agent-0" })).record, null);
  assert.equal((await app.session({ agentId: "agent-50" })).record, null);
});

test("history and bot opens do not create or replace injection records", async (t) => {
  const app = await fixture(t);
  await app.open({ reason: "create" });
  const saved = (await app.session()).record;
  assert.ok(saved);
  for (const [agentId, skipped] of [
    ["history", { purpose: "history" }],
    ["bot", { labels: { "paseo-bots.bot": "" } }],
  ] as const) {
    assert.equal(await app.open({ ...skipped, agentId }), undefined);
    assert.equal((await app.session({ agentId })).record, null);
    assert.equal(await app.open({ ...skipped, reason: "refresh" }), undefined);
    assert.deepEqual((await app.session()).record, saved);
  }
});

test("records a disabled provider and all its configured entries", async (t) => {
  const app = await fixture(t, { ...defaultValues, providers: [], composio: { enabled: true, name: "tools" } });
  assert.equal(await app.open(), undefined);
  const { record, preview, changedSinceOpen } = await app.session();
  assert.ok(record);
  assert.equal(record.openReason, "resume");
  assert.ok(record.openedAt > 0);
  assert.deepEqual(preview, { provider, reason: "providerDisabled", entries: [
    { id: "static", name: "static", kind: "static", status: "skipped", reason: "providerDisabled" },
    { id: "composio", name: "tools", kind: "composio", status: "skipped", reason: "providerDisabled" },
  ] });
  assert.equal(record.reason, "providerDisabled");
  assert.deepEqual(record.entries, preview?.entries);
  assert.equal(changedSinceOpen, false);
});

test("previews disabled and signed-out entries without starting a gateway or making a request", async (t) => {
  const app = await fixture(t, {
    ...defaultValues,
    servers: [...entries(oauthUrl), { ...staticEntry, id: "off", name: "off", enabled: false }],
    composio: { enabled: true, name: "tools" },
  });
  const listen = t.mock.method(Server.prototype, "listen", () => { throw new Error("Unexpected gateway"); });
  const fetch = t.mock.method(globalThis, "fetch", async () => { throw new Error("Unexpected network request"); });
  const draft = await app.session();
  assert.equal(draft.record, null);
  assert.equal(draft.changedSinceOpen, false);
  assert.deepEqual(draft.preview?.entries, [
    { id: "static", name: "static", kind: "static", status: "injected" },
    { id: "managed", name: "managed", kind: "oauth", status: "skipped", reason: "oauthUnavailable" },
    { id: "off", name: "off", kind: "static", status: "skipped", reason: "entryDisabled" },
    { id: "composio", name: "tools", kind: "composio", status: "skipped", reason: "composioUnavailable" },
  ]);
  assert.equal(listen.mock.callCount(), 0);
  assert.equal(fetch.mock.callCount(), 0);
  listen.mock.restore();
  t.mock.method(console, "error", () => {});
  assert.deepEqual(await app.open().then((reply) => reply?.mcpServers), { static: staticEntry.config });
  assert.deepEqual((await app.session()).record?.entries, draft.preview?.entries);
  assert.equal(fetch.mock.callCount(), 0);
});

test("records an unavailable gateway for managed entries and still injects static entries", async (t) => {
  const app = await fixture(t, { ...defaultValues, servers: entries(oauthUrl), composio: { enabled: true, name: "tools" } });
  const listen = t.mock.method(Server.prototype, "listen", () => { throw new Error("private gateway error"); });
  const log = t.mock.method(console, "error", () => {});
  assert.deepEqual((await app.open())?.mcpServers, { static: staticEntry.config });
  assert.equal(listen.mock.callCount(), 1);
  const { record, preview } = await app.session();
  assert.deepEqual(record?.entries.map(({ reason }) => reason), [undefined, "gatewayUnavailable", "gatewayUnavailable"]);
  assert.deepEqual(preview?.entries.map(({ reason }) => reason), [undefined, "oauthUnavailable", "composioUnavailable"]);
  assert.doesNotMatch(JSON.stringify(log.mock.calls.map(({ arguments: args }) => args)), /private gateway error/);
});

test("keeps injection working and does not log if recording throws", async (t) => {
  const app = await fixture(t);
  const save = t.mock.method(SessionMcpRecords.prototype, "save", () => { throw new Error("private record error"); });
  const log = t.mock.method(console, "error", () => {});
  assert.deepEqual((await app.open())?.mcpServers, { static: staticEntry.config });
  assert.equal(save.mock.callCount(), 1);
  assert.equal((await app.session()).record, null);
  assert.equal(log.mock.callCount(), 0);
});

test("compares injected entries by identity and name, independent of order", async (t) => {
  const second = { ...staticEntry, id: "second", name: "second" };
  const app = await fixture(t, { ...defaultValues, servers: [staticEntry, second] });
  assert.equal((await app.session()).changedSinceOpen, false);
  await app.open();
  assert.equal((await app.session()).changedSinceOpen, false);
  const recordOnly = await app.session({ agentId: request.agentId });
  assert.equal(recordOnly.preview, null);
  assert.equal(recordOnly.changedSinceOpen, false);
  app.setValues({ ...defaultValues, servers: [second, staticEntry] });
  assert.equal((await app.session()).changedSinceOpen, false);
  app.setValues({ ...defaultValues, servers: [{ ...second, name: "renamed" }, staticEntry] });
  assert.equal((await app.session()).changedSinceOpen, true);
  app.setValues({ ...defaultValues, servers: [{ ...second, enabled: false }, staticEntry] });
  assert.equal((await app.session()).changedSinceOpen, true);
});

test("compares static launch settings independently of server, header and env key order", async (t) => {
  const stdio = { ...staticEntry, config: { ...staticEntry.config, args: ["first", "second"], env: { A: "one", B: "two" } } };
  const remote = { ...staticEntry, id: "remote", name: "remote", config: {
    type: "http" as const, url: "https://static.example.test/mcp", headers: { A: "one", B: "two" },
  } };
  const app = await fixture(t, { ...defaultValues, servers: [stdio, remote] });
  await app.open();
  app.setValues({ ...defaultValues, servers: [
    { ...remote, config: { ...remote.config, headers: { B: "two", A: "one" } } },
    { ...stdio, config: { ...stdio.config, env: { B: "two", A: "one" } } },
  ] });
  assert.equal((await app.session()).changedSinceOpen, false);

  const changes: [string, SwitchboardValues["servers"]][] = [
    ["url", [stdio, { ...remote, config: { ...remote.config, url: "https://static.example.test/new" } }]],
    ["headers", [stdio, { ...remote, config: { ...remote.config, headers: { ...remote.config.headers, A: "updated" } } }]],
    ["env", [{ ...stdio, config: { ...stdio.config, env: { ...stdio.config.env, A: "updated" } } }, remote]],
    ["command", [{ ...stdio, config: { ...stdio.config, command: "updated" } }, remote]],
    ["args", [{ ...stdio, config: { ...stdio.config, args: ["second", "first"] } }, remote]],
  ];
  const results = [];
  for (const [field, servers] of changes) {
    app.setValues({ ...defaultValues, servers });
    results.push([field, (await app.session()).changedSinceOpen]);
  }
  assert.deepEqual(results, changes.map(([field]) => [field, true]));
  await app.open({ reason: "refresh" });
  assert.equal((await app.session()).changedSinceOpen, false);
});

test("does not report changes when settings cannot be read after an injection", async (t) => {
  const { home } = await oauthHome(t);
  let readable = true;
  const values = switchboardSettings.schema.parse(defaultValues);
  const app = startPlugin(home, async () => {
    if (!readable) throw new Error("fixture-settings-secret");
    return { status: "ready", values, revision: "saved" };
  });
  t.after(app.cleanup);
  assert.deepEqual((await app.hook({ request }))?.mcpServers, { static: staticEntry.config });
  readable = false;
  const raw = await app.rpcRaw(sessionMcpRpc.name, input);
  const { record, preview, changedSinceOpen } = sessionMcpRpc.output.parse(raw);
  assert.equal(record?.entries[0]?.status, "injected");
  assert.equal(preview?.reason, "settingsUnavailable");
  assert.equal(changedSinceOpen, false);
  assert.doesNotMatch(JSON.stringify(raw), /fixture-settings-secret/);
});

test("returns only display fields for linked credentials, expired tokens and static secrets", async (t) => {
  const { home } = await oauthHome(t);
  const secrets = {
    access: "fixture-access-secret", refresh: "fixture-refresh-secret", client: "fixture-client-secret",
    composio: "ak_fixture-composio-key", mcpUrl: "https://router.composio.dev/fixture-private-session",
    password: "fixture-url-password", header: "fixture-header-secret", env: "fixture-env-secret", arg: "fixture-arg-secret",
  };
  const remote = { type: "http", url: `https://fixture-user:${secrets.password}@example.test/mcp`, headers: { Authorization: secrets.header } } as const;
  const expiredUrl = "https://expired.example.test/mcp";
  const nextOAuthUrl = "https://other-oauth.example.test/mcp";
  let values = switchboardSettings.schema.parse({
    ...defaultValues,
    servers: [
      { ...staticEntry, config: { ...staticEntry.config, args: [secrets.arg], env: { SECRET: secrets.env } } },
      { ...staticEntry, id: "remote", name: "remote", config: remote },
      entries(oauthUrl)[1],
      { id: "expired", name: "expired", enabled: true, auth: "oauth", config: { type: "http", url: expiredUrl } },
    ],
    composio: { enabled: true, name: "tools" },
  });
  const store = createCredentialStore(home);
  const oauth = {
    as: { issuer: oauthUrl, token_endpoint: oauthUrl },
    client: { client_id: "fixture-client", client_secret: secrets.client, redirect_uri: "http://localhost", auth_method: "client_secret_basic" as const },
    updatedAt: new Date().toISOString(),
    tokens: { access_token: secrets.access, refresh_token: secrets.refresh },
  };
  await store.update((current) => ({
    ...current,
    oauth: {
      [oauthUrl]: oauth,
      [nextOAuthUrl]: oauth,
      [expiredUrl]: { ...oauth, tokens: { access_token: secrets.access, expires_at: 0 } },
    },
    composio: { mode: "project", userId: "fixture-user", apiKey: secrets.composio, session: { id: "fixture-session", mcpUrl: secrets.mcpUrl } },
  }));
  const app = startPlugin(home, async () => ({ status: "ready", values, revision: "saved" }));
  t.after(app.cleanup);
  const fetch = t.mock.method(globalThis, "fetch", async () => { throw new Error("Unexpected network request"); });
  const log = t.mock.method(console, "error", () => {});
  const hooked = await app.hook({ request });
  assert.deepEqual(Object.keys(hooked?.mcpServers ?? {}), ["static", "remote", "managed", "tools"]);
  const raw = await app.rpcRaw(sessionMcpRpc.name, input);
  const response = sessionMcpRpc.output.parse(raw);
  assert.deepEqual(response, raw);
  assert.deepEqual(response.record?.entries, response.preview?.entries);
  assert.deepEqual(response.preview?.entries.map(({ reason }) => reason), [undefined, undefined, undefined, "oauthUnavailable", undefined]);
  assert.equal(response.changedSinceOpen, false);
  const output = JSON.stringify([raw, log.mock.calls.map(({ arguments: args }) => args)]);
  for (const secret of Object.values(secrets)) assert.equal(output.includes(secret), false);
  for (const config of Object.values(hooked?.mcpServers ?? {})) {
    if (config.type === "http") {
      assert.equal(output.includes(config.url), false);
      if (config.headers?.Authorization) assert.equal(output.includes(config.headers.Authorization), false);
    }
  }
  assert.equal(output.includes(oauthUrl), false);
  assert.equal(output.includes(staticEntry.config.command), false);
  assert.doesNotMatch(output, /fingerprint|[a-f0-9]{64}/i);

  const managed = values.servers.find(({ name }) => name === "managed");
  assert.ok(managed && isOAuthEntry(managed));
  const updateManaged = (config: typeof managed.config) => {
    values = { ...values, servers: values.servers.map((entry) => entry.id === managed.id ? { ...entry, config } : entry) };
  };
  updateManaged({ ...managed.config, url: nextOAuthUrl });
  assert.equal((await app.rpc(sessionMcpRpc, input)).changedSinceOpen, false);
  updateManaged({ ...managed.config, headers: { "X-Configured": "updated" } });
  assert.equal((await app.rpc(sessionMcpRpc, input)).changedSinceOpen, false);
  updateManaged({ ...managed.config, alwaysLoad: false });
  assert.equal((await app.rpc(sessionMcpRpc, input)).changedSinceOpen, true);
  assert.equal(fetch.mock.callCount(), 0);
});

test("bounds each optional session MCP query field", () => {
  assert.deepEqual(sessionMcpRpc.input.parse({}), {});
  for (const [key, max] of [["agentId", 256], ["provider", 128], ["cwd", 4096]] as const) {
    assert.equal(sessionMcpRpc.input.safeParse({ [key]: "x".repeat(max) }).success, true);
    assert.equal(sessionMcpRpc.input.safeParse({ [key]: "x".repeat(max + 1) }).success, false);
    assert.equal(sessionMcpRpc.input.safeParse({ [key]: "" }).success, false);
  }
});
