import assert from "node:assert/strict";
import { Server } from "node:net";
import { test, type TestContext } from "node:test";
import type { RpcInput } from "@getpaseo/plugin";
import { composioKeyRpc } from "../shared/composio-contracts.ts";
import { COMPOSIO_SERVER_ID, parseSessionDisabled, SESSION_DISABLED_KEY, sessionMcpRpc } from "../shared/session-mcp-contracts.ts";
import { isOAuthEntry, switchboardSettings, type SwitchboardValues } from "../shared/switchboard.ts";
import { composioFixture } from "./fixtures/composio.ts";
import { baseRequest, entries, staticEntry } from "./fixtures/oauth-runtime.ts";
import { oauthHome } from "./fixtures/oauth.ts";
import { startPlugin, type AgentRead } from "./fixtures/plugin.ts";
import { SessionMcpRecords } from "./session-mcp.ts";
import { createCredentialStore } from "./store.ts";

const provider = "fixture-provider";
const request = { ...baseRequest, provider };
const input = { agentId: request.agentId, provider };
const oauthUrl = "https://oauth.example.test/mcp";
const defaultValues = { providers: [provider], servers: [staticEntry] };
const otherStatic = { ...staticEntry, id: "other", name: "other" };

async function fixture(t: TestContext, initial: unknown = defaultValues, readAgent?: AgentRead) {
  const { home } = await oauthHome(t);
  let values = switchboardSettings.schema.parse(initial);
  const app = startPlugin(home, async () => ({ status: "ready", revision: "saved", values }), readAgent);
  t.after(app.cleanup);
  return {
    ...app,
    setValues(next: Partial<SwitchboardValues>) { values = switchboardSettings.schema.parse(next); },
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

test("reports a Bot session before and after reopening, including when a previous injection record exists", async (t) => {
  const botId = "bot-agent";
  const labels: Record<string, string> = { "paseo-bots.bot": "", "other-plugin": "fixture-private-label" };
  const botAgents = new Set([botId]);
  const app = await fixture(t, {
    ...defaultValues, servers: [staticEntry, otherStatic, { ...staticEntry, id: "third", name: "third" }],
  }, async (agentId) => ({ provider, labels: botAgents.has(agentId) ? labels : {} }));

  const draft = await app.session({ provider });
  assert.equal(draft.preview?.entries.filter(({ status }) => status === "injected").length, 3);
  const assertBot = async (query: RpcInput<typeof sessionMcpRpc>) => {
    const result = await app.session(query);
    assert.deepEqual(result.preview, { provider, entries: [], reason: "botSession" });
    assert.equal(result.record, null);
    assert.equal(result.changedSinceOpen, false);
    assert.doesNotMatch(JSON.stringify(result), /fixture-private-label/);
  };
  await assertBot({ agentId: botId, provider });
  assert.equal(await app.open({ agentId: botId, reason: "refresh", labels }), undefined);
  await assertBot({ agentId: botId });

  await app.open({ reason: "create" });
  assert.equal((await app.session()).record?.entries.filter(({ status }) => status === "injected").length, 3);
  botAgents.add(request.agentId);
  assert.equal(await app.open({ reason: "refresh", labels }), undefined);
  await assertBot(input);
});

test("does not estimate injections for an agent whose labels could not be read", async (t) => {
  const app = await fixture(t, defaultValues, async (agentId) => {
    if (agentId === "failed-agent") throw new Error("fixture-private-lookup-error");
    return null;
  });
  for (const agentId of ["missing-agent", "failed-agent"]) {
    const result = await app.session({ agentId, provider });
    assert.equal(result.record, null);
    assert.equal(result.preview, null);
    assert.equal(result.changedSinceOpen, false);
    assert.doesNotMatch(JSON.stringify(result), /fixture-private-lookup-error/);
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
    { id: COMPOSIO_SERVER_ID, name: "tools", kind: "composio", status: "skipped", reason: "providerDisabled" },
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
    { id: COMPOSIO_SERVER_ID, name: "tools", kind: "composio", status: "skipped", reason: "composioUnavailable" },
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

test("filters session-disabled entries before starting the gateway", async (t) => {
  const app = await fixture(t, {
    ...defaultValues, servers: [...entries(oauthUrl), otherStatic], composio: { enabled: true, name: "tools" },
  });
  const listen = t.mock.method(Server.prototype, "listen", () => { throw new Error("Unexpected gateway"); });
  const metadata = { [SESSION_DISABLED_KEY]: ["static", "managed", COMPOSIO_SERVER_ID], otherPlugin: "kept" };
  const reply = await app.open({ metadata });
  assert.deepEqual(reply?.mcpServers, { other: otherStatic.config });
  assert.equal(Object.hasOwn(reply!, "metadata"), false);
  assert.deepEqual(metadata, { mcpSwitchboardDisabled: ["static", "managed", COMPOSIO_SERVER_ID], otherPlugin: "kept" });
  assert.equal(listen.mock.callCount(), 0);
  assert.deepEqual((await app.session()).record?.entries.map(({ status, reason }) => [status, reason]), [
    ["skipped", "sessionDisabled"], ["skipped", "sessionDisabled"], ["injected", undefined], ["skipped", "sessionDisabled"],
  ]);
});

test("toggles a legacy composio server and managed Composio independently", async (t) => {
  const service = composioFixture(t);
  const legacy = { ...staticEntry, id: "composio", name: "legacy" };
  const app = await fixture(t, { ...defaultValues, servers: [legacy], composio: { enabled: true, name: "tools" } });
  await app.rpc(composioKeyRpc, { apiKey: service.secrets.project });

  for (const [id, injectedName] of [[legacy.id, "tools"], [COMPOSIO_SERVER_ID, legacy.name]]) {
    const disabled = [id];
    const opened = await app.open({ metadata: { [SESSION_DISABLED_KEY]: disabled } });
    assert.deepEqual(Object.keys(opened?.mcpServers ?? {}), [injectedName]);

    const draft = await app.session(sessionMcpRpc.input.parse({ provider, disabled }));
    const active = await app.session();
    const shown = draft.preview?.entries ?? [];
    assert.deepEqual(shown.map(({ id, name }) => [id, name]), [
      [legacy.id, legacy.name], [COMPOSIO_SERVER_ID, "tools"],
    ]);
    assert.deepEqual(shown.filter(({ status }) => status === "injected").map(({ name }) => name), [injectedName]);
    assert.deepEqual(shown.filter(({ status }) => status === "skipped").map(({ id, reason }) => [id, reason]), [[id, "sessionDisabled"]]);
    assert.deepEqual(active.record?.entries, shown);
    assert.equal(active.changedSinceOpen, false);
    assert.equal(JSON.stringify([draft, active]).includes(service.secrets.project), false);
  }
});

test("keeps a session-disabled OAuth entry and static entry off when gateway startup for Composio times out", { timeout: 5_000 }, async (t) => {
  const app = await fixture(t, {
    ...defaultValues, servers: [...entries(oauthUrl), otherStatic], composio: { enabled: true, name: "tools" },
  });
  const listen = t.mock.method(Server.prototype, "listen", function (this: Server) { return this; });
  const reply = await app.open({ metadata: { [SESSION_DISABLED_KEY]: ["static", "managed"] } });
  assert.deepEqual(reply?.mcpServers, { other: otherStatic.config });
  assert.equal(listen.mock.callCount(), 1);
  assert.deepEqual((await app.session()).record?.entries.map(({ reason }) => reason), [
    "sessionDisabled", "sessionDisabled", undefined, "gatewayUnavailable",
  ]);
});

test("keeps a session-disabled Composio entry and static entry off when the OAuth gateway fails", async (t) => {
  const app = await fixture(t, {
    ...defaultValues, servers: [...entries(oauthUrl), otherStatic], composio: { enabled: true, name: "tools" },
  });
  t.mock.method(Server.prototype, "listen", () => { throw new Error("private gateway error"); });
  const log = t.mock.method(console, "error", () => {});
  const reply = await app.open({ metadata: { [SESSION_DISABLED_KEY]: ["static", COMPOSIO_SERVER_ID] } });
  assert.deepEqual(reply?.mcpServers, { other: otherStatic.config });
  const session = await app.session();
  assert.deepEqual(session.record?.entries.map(({ reason }) => reason), [
    "sessionDisabled", "gatewayUnavailable", undefined, "sessionDisabled",
  ]);
  assert.doesNotMatch(JSON.stringify([session, log.mock.calls.map(({ arguments: args }) => args)]), /private gateway error/);
});

test("ignores malformed metadata and keeps valid disabled ids even in long lists", async (t) => {
  const app = await fixture(t, { ...defaultValues, servers: [staticEntry, otherStatic] });
  for (const value of ["static", { 0: "static", length: 1 }]) {
    assert.deepEqual((await app.open({ metadata: { [SESSION_DISABLED_KEY]: value } }))?.mcpServers, {
      static: staticEntry.config, other: otherStatic.config,
    });
  }
  const reply = await app.open({ metadata: { [SESSION_DISABLED_KEY]: [null, 1, {}, "invalid/id", "static", "static"] } });
  assert.deepEqual(reply?.mcpServers, { other: otherStatic.config });
  assert.deepEqual((await app.session()).record?.entries.map(({ reason }) => reason), ["sessionDisabled", undefined]);

  const disabled = [...Array.from({ length: 257 }, (_, index) => `removed-${index}`), staticEntry.id];
  const opened = await app.open({ metadata: { [SESSION_DISABLED_KEY]: disabled } });
  assert.deepEqual(opened?.mcpServers, { other: otherStatic.config });
  const draft = await app.session(sessionMcpRpc.input.parse({ provider, disabled }));
  const active = await app.session();
  assert.deepEqual(draft.preview?.entries.map(({ reason }) => reason), ["sessionDisabled", undefined]);
  assert.deepEqual(active.record?.entries, draft.preview?.entries);
  assert.equal(active.changedSinceOpen, false);
});

test("uses query-disabled ids without a record and keeps recorded ids for change detection", async (t) => {
  const app = await fixture(t, {
    ...defaultValues, servers: [...entries(oauthUrl), otherStatic], composio: { enabled: true, name: "tools" },
  });
  const disabled = ["static", "managed", COMPOSIO_SERVER_ID, "removed"];
  for (const query of [{ provider, disabled }, { ...input, disabled }]) {
    const draft = await app.session(query);
    assert.equal(draft.record, null);
    assert.deepEqual(draft.preview?.entries.map(({ reason }) => reason), [
      "sessionDisabled", "sessionDisabled", undefined, "sessionDisabled",
    ]);
    assert.equal(draft.changedSinceOpen, false);
  }
  await app.open({ metadata: { [SESSION_DISABLED_KEY]: disabled } });
  for (const query of [input, { ...input, disabled: ["other"] }]) {
    const active = await app.session(query);
    assert.deepEqual(active.record?.entries, active.preview?.entries);
    assert.equal(active.changedSinceOpen, false);
  }
  const added = { ...staticEntry, id: "removed", name: "added" };
  app.setValues({ ...defaultValues, servers: [...defaultValues.servers, otherStatic, added] });
  assert.equal((await app.session()).changedSinceOpen, false);
  app.setValues({ ...defaultValues, servers: [...defaultValues.servers, { ...otherStatic, enabled: false }, added] });
  assert.equal((await app.session()).changedSinceOpen, true);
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
  const disabledRequest = { ...request, agentId: "disabled-agent", metadata: { [SESSION_DISABLED_KEY]: ["static", "managed", COMPOSIO_SERVER_ID] } };
  assert.deepEqual((await app.hook({ request: disabledRequest }))?.mcpServers, { remote });
  const disabledResult = await app.rpcRaw(sessionMcpRpc.name, { ...input, agentId: disabledRequest.agentId });
  assert.deepEqual(sessionMcpRpc.output.parse(disabledResult).record?.entries.map(({ reason }) => reason), [
    "sessionDisabled", undefined, "sessionDisabled", "oauthUnavailable", "sessionDisabled",
  ]);
  const raw = await app.rpcRaw(sessionMcpRpc.name, input);
  const response = sessionMcpRpc.output.parse(raw);
  assert.deepEqual(response, raw);
  assert.deepEqual(response.record?.entries, response.preview?.entries);
  assert.deepEqual(response.preview?.entries.map(({ reason }) => reason), [undefined, undefined, undefined, "oauthUnavailable", undefined]);
  assert.equal(response.changedSinceOpen, false);
  const output = JSON.stringify([raw, disabledResult, log.mock.calls.map(({ arguments: args }) => args)]);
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

test("the session MCP RPC validates disabled ids without capping the list length", () => {
  const disabled = ["valid_Id-123", "composio", COMPOSIO_SERVER_ID, "a".repeat(1025),
    ...Array.from({ length: 257 }, (_, index) => `entry-${index}`)];
  assert.deepEqual(sessionMcpRpc.input.parse({ disabled }), { disabled });
  for (const invalid of ["static", [1], [""], ["invalid/id"], [":other"]]) {
    assert.equal(sessionMcpRpc.input.safeParse({ disabled: invalid }).success, false);
  }
});

test("the shared session metadata parser keeps unique valid ids in order", () => {
  const legacyId = "a".repeat(1025);
  const ids = Array.from({ length: 257 }, (_, index) => `entry-${index}`);
  const disabled = [...ids, "static", 1, "static", "invalid/id", ":other", "composio", COMPOSIO_SERVER_ID, legacyId, COMPOSIO_SERVER_ID];
  assert.deepEqual(parseSessionDisabled(disabled), [...ids, "static", "composio", COMPOSIO_SERVER_ID, legacyId]);
  assert.deepEqual(parseSessionDisabled("static"), []);
});
