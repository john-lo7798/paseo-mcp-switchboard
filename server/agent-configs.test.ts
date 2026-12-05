import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { inspect } from "node:util";
import type { PluginHookPayload } from "@getpaseo/plugin/server";
import { listAgentConfigsRpc } from "../shared/agent-config-contracts.ts";
import { SESSION_DISABLED_KEY, SESSION_TAG_KEY, sessionMcpRpc } from "../shared/session-mcp-contracts.ts";
import { switchboardSettings, type SwitchboardValues } from "../shared/switchboard.ts";
import { baseRequest, staticEntry } from "./fixtures/oauth-runtime.ts";
import { oauthHome } from "./fixtures/oauth.ts";
import { startPlugin } from "./fixtures/plugin.ts";

const { schema } = switchboardSettings;
const provider = "codex";
const secondEntry = { ...staticEntry, id: "second", name: "second" };
const agentConfig = { id: "review", name: "Reviewer", provider, systemPrompt: "fixture-private-system-prompt" };
const extendedPrompt = `${agentConfig.systemPrompt}\n\nPaseo adds instructions here.`;
const profiles = [
  { id: "review-mcp", name: "Review tools", disabled: [staticEntry.id] },
  { id: "default-mcp", name: "Codex tools", disabled: [secondEntry.id] },
];
const defaultValues = {
  profiles, servers: [staticEntry, secondEntry],
  agentConfigBindings: { [agentConfig.id]: profiles[0].id },
  providerProfileDefaults: { codex: profiles[1].id },
};
const agentSource = { kind: "agentConfig", agentConfigName: agentConfig.name, profileName: profiles[0].name };
const providerSource = { kind: "providerDefault", profileName: profiles[1].name };
type CreateRequest = PluginHookPayload<"agent.create.before">["request"];

function configResponse(agentProfiles: unknown[]) {
  return { config: { agentProfiles, env: { API_KEY: "fixture-private-daemon-key" } } };
}

async function fixture(t: TestContext, {
  values = defaultValues,
  readConfig = async () => configResponse([agentConfig]),
}: { values?: Partial<SwitchboardValues>; readConfig?: () => unknown } = {}) {
  const { home } = await oauthHome(t);
  const saved = { status: "ready" as const, values: schema.parse(values), revision: "saved" };
  const app = startPlugin(home, async () => saved, undefined, readConfig);
  t.after(app.cleanup);
  return {
    ...app,
    createSession: (overrides: Partial<CreateRequest> = {}) => app.create({ request: {
      config: { cwd: "/tmp", provider, systemPrompt: extendedPrompt }, workspaceId: null, ...overrides,
    } }),
    open: (overrides: Partial<typeof baseRequest> = {}) => app.hook({ request: {
      ...baseRequest, provider, reason: "create", ...overrides,
    } }),
    record: async (agentId = baseRequest.agentId) => (await app.rpc(sessionMcpRpc, { agentId })).record,
  };
}

test("applies a bound Profile by exact prefix, preserves the composer tag and records only names on open and refresh", async (t) => {
  const app = await fixture(t);
  const metadata = { [SESSION_TAG_KEY]: "sb-existing-tag", otherPlugin: "kept" };
  const created = await app.createSession({ metadata });
  assert.deepEqual(created?.metadata, { ...metadata, [SESSION_DISABLED_KEY]: profiles[0].disabled });
  assert.equal(Object.hasOwn(metadata, SESSION_DISABLED_KEY), false);
  const persisted = JSON.parse(JSON.stringify(created?.metadata));
  assert.deepEqual((await app.open({ metadata: persisted }))?.mcpServers, { second: secondEntry.config });
  const raw = await app.rpcRaw(sessionMcpRpc.name, { agentId: baseRequest.agentId });
  assert.deepEqual(sessionMcpRpc.output.parse(raw).record?.profileSource, agentSource);
  assert.doesNotMatch(JSON.stringify(raw), /fixture-private-system-prompt|review-mcp|sb-existing-tag/);
  await app.open({ reason: "refresh", metadata: persisted });
  assert.deepEqual((await app.record())?.profileSource, agentSource);
});

test("ignores a matching prompt from another provider and generates a tag for a Provider default", async (t) => {
  const app = await fixture(t, { readConfig: async () => configResponse([{ ...agentConfig, provider: "claude" }]) });
  const created = await app.createSession();
  assert.deepEqual(created?.metadata?.[SESSION_DISABLED_KEY], profiles[1].disabled);
  assert.match(String(created?.metadata?.[SESSION_TAG_KEY]), /^sb-[a-z0-9]+-[a-z0-9]+$/);
  assert.deepEqual((await app.open({ metadata: created?.metadata }))?.mcpServers, { static: staticEntry.config });
  assert.deepEqual((await app.record())?.profileSource, providerSource);
});

test("ignores Agent configs with absent, empty or whitespace-only prompts", async (t) => {
  const app = await fixture(t, {
    values: { ...defaultValues, agentConfigBindings: { ...defaultValues.agentConfigBindings, "empty-2": profiles[0].id } },
    readConfig: async () => configResponse([agentConfig, ...[undefined, "", "\n "].map((systemPrompt, i) => ({
      ...agentConfig, id: `empty-${i}`, systemPrompt,
    }))]),
  });
  const created = await app.createSession({ config: { cwd: "/tmp", provider, systemPrompt: `\n ${extendedPrompt}` } });
  assert.deepEqual(created?.metadata?.[SESSION_DISABLED_KEY], profiles[1].disabled);
  const matched = await app.createSession();
  assert.deepEqual(matched?.metadata?.[SESSION_DISABLED_KEY], profiles[0].disabled);
});

test("keeps the short Agent config matchable and uses the Provider default for the longer prompt", async (t) => {
  const longer = { ...agentConfig, id: "longer", name: "Longer", systemPrompt: `${agentConfig.systemPrompt} and write tests` };
  const configs = [agentConfig];
  const app = await fixture(t, {
    values: { ...defaultValues, profiles: [{ ...profiles[0], disabled: [] }, profiles[1]] },
    readConfig: async () => configResponse(configs),
  });
  assert.deepEqual((await app.createSession())?.metadata?.[SESSION_DISABLED_KEY], []);
  configs.push(longer);

  const list = await app.rpc(listAgentConfigsRpc, {});
  assert.deepEqual(list, { status: "ready", agentConfigs: [
    { id: agentConfig.id, name: agentConfig.name, provider, matchable: true },
    { id: longer.id, name: longer.name, provider, matchable: false, reason: "ambiguous" },
  ] });

  const short = await app.createSession();
  assert.deepEqual(short?.metadata?.[SESSION_DISABLED_KEY], []);
  assert.deepEqual((await app.open({ metadata: short?.metadata }))?.mcpServers, {
    static: staticEntry.config, second: secondEntry.config,
  });
  const long = await app.createSession({ config: { cwd: "/tmp", provider, systemPrompt: `${longer.systemPrompt}\n\nPaseo` } });
  assert.deepEqual(long?.metadata?.[SESSION_DISABLED_KEY], profiles[1].disabled);
  assert.deepEqual((await app.open({ metadata: long?.metadata }))?.mcpServers, { static: staticEntry.config });
});

test("a unique unbound Agent config and a deleted bound Profile both fall back to Provider default", async (t) => {
  const deleted = await fixture(t, { values: { ...defaultValues, profiles: [profiles[1]] } });
  const unbound = await fixture(t, { readConfig: async () => configResponse([{ ...agentConfig, id: "unbound" }]) });
  for (const app of [deleted, unbound]) {
    assert.deepEqual((await app.createSession())?.metadata?.[SESSION_DISABLED_KEY], profiles[1].disabled);
  }
});

test("manual metadata wins, including an explicit empty list, and no source is recorded", async (t) => {
  const readConfig = t.mock.fn(async () => configResponse([agentConfig]));
  const app = await fixture(t, { readConfig });
  for (const disabled of [[secondEntry.id], [], null]) {
    const metadata = { [SESSION_DISABLED_KEY]: disabled, [SESSION_TAG_KEY]: "sb-existing-tag" };
    assert.equal(await app.createSession({ metadata }), undefined);
    assert.deepEqual(metadata[SESSION_DISABLED_KEY], disabled);
    await app.open({ metadata });
    assert.equal((await app.record())?.profileSource, undefined);
  }
  assert.equal(readConfig.mock.callCount(), 0);
});

test("a manual retry clears an automatic source left by a failed creation with the same tag", async (t) => {
  const app = await fixture(t);
  const draftMetadata = { [SESSION_TAG_KEY]: "sb-retry-tag" };
  const abandoned = await app.createSession({ metadata: draftMetadata });
  assert.deepEqual(abandoned?.metadata, { ...draftMetadata, [SESSION_DISABLED_KEY]: profiles[0].disabled });

  // The first request failed before open.before. The composer retries with the same tag.
  const metadata = { ...draftMetadata, [SESSION_DISABLED_KEY]: [secondEntry.id] };
  assert.equal(await app.createSession({ metadata }), undefined);
  assert.deepEqual((await app.open({ metadata }))?.mcpServers, { static: staticEntry.config });
  const record = await app.record();
  assert.ok(record);
  assert.equal(record.profileSource, undefined);
});

test("no matching Profile leaves metadata alone and an empty automatic Profile still records its source", async (t) => {
  const unmatched = await fixture(t, { values: { ...defaultValues, providerProfileDefaults: {} } });
  const config = { cwd: "/tmp", provider, systemPrompt: "no match" };
  assert.equal(await unmatched.createSession({ config }), undefined);

  const empty = await fixture(t, { values: { ...defaultValues, profiles: [{ ...profiles[0], disabled: [] }] } });
  const created = await empty.createSession();
  assert.deepEqual(created?.metadata?.[SESSION_DISABLED_KEY], []);
  await empty.open({ metadata: created?.metadata });
  assert.deepEqual((await empty.record())?.profileSource, agentSource);
});

test("concurrent creates with the same disabled list retain their sources when opened out of order", async (t) => {
  const app = await fixture(t, { values: {
    ...defaultValues, profiles: [profiles[0], { ...profiles[1], disabled: profiles[0].disabled }],
  } });
  const [byConfig, byProvider] = await Promise.all([
    app.createSession(), app.createSession({ config: { cwd: "/tmp", provider } }),
  ]);
  assert.ok(byConfig?.metadata && byProvider?.metadata);
  assert.notEqual(byConfig.metadata[SESSION_TAG_KEY], byProvider.metadata[SESSION_TAG_KEY]);
  await app.open({ agentId: "by-provider", metadata: byProvider.metadata });
  await app.open({ agentId: "by-config", metadata: byConfig.metadata });
  assert.deepEqual((await app.record("by-config"))?.profileSource, agentSource);
  assert.deepEqual((await app.record("by-provider"))?.profileSource, providerSource);
});

test("a rejected config read falls back, and the RPC and logs never expose the error or the prompt", async (t) => {
  const logs = (["error", "warn", "info", "log"] as const).map((method) => t.mock.method(console, method, () => {}));
  const app = await fixture(t, { readConfig: async () => { throw new Error(`${agentConfig.systemPrompt} fixture-private-read-key`); } });
  assert.deepEqual((await app.createSession())?.metadata?.[SESSION_DISABLED_KEY], profiles[1].disabled);
  const output = await app.rpcRaw(listAgentConfigsRpc.name, {});
  assert.deepEqual(output, { status: "error", error: "agentConfigsUnavailable" });
  const logArgs = logs.flatMap((log) => log.mock.calls.map(({ arguments: args }) => args));
  assert.doesNotMatch(inspect([output, logArgs], { depth: null }), /fixture-private-system-prompt|fixture-private-read-key/);
});

test("a config read times out after 2 seconds and creation falls back", async (t) => {
  let onRead!: () => void;
  const configReadStarted = new Promise<void>((resolve) => { onRead = resolve; });
  const app = await fixture(t, { readConfig: () => {
    onRead();
    return new Promise(() => {});
  } });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const creating = app.createSession();
  await configReadStarted;
  t.mock.timers.tick(2_000);
  assert.deepEqual((await creating)?.metadata?.[SESSION_DISABLED_KEY], profiles[1].disabled);
  const listing = app.rpc(listAgentConfigsRpc, {});
  t.mock.timers.tick(2_000);
  assert.deepEqual(await listing, { status: "error", error: "agentConfigsUnavailable" });
});

test("a Bot's first open skips injection and consumes its pending source without recording it", async (t) => {
  const app = await fixture(t);
  const created = await app.createSession();
  assert.ok(created?.metadata);
  const metadata = created.metadata;
  assert.deepEqual(metadata[SESSION_DISABLED_KEY], profiles[0].disabled);
  assert.equal(await app.open({ labels: { "paseo-bots.bot": "" }, metadata }), undefined);
  assert.equal(await app.record(), null);
  await app.open({ agentId: "another-agent", metadata });
  assert.equal((await app.record("another-agent"))?.profileSource, undefined);
});

test("Agent config RPC only returns allowlisted display fields and reports both kinds of ambiguity", async (t) => {
  const app = await fixture(t, { readConfig: async () => configResponse([
    { ...agentConfig, options: { apiKey: "fixture-private-option" }, env: { KEY: "fixture-private-env" }, key: "fixture-private-key" },
    { ...agentConfig, id: "longer", name: "Longer", systemPrompt: `${agentConfig.systemPrompt}\nMore` },
    { ...agentConfig, id: "equal", name: "Equal" },
    { ...agentConfig, id: "different-provider", name: "Claude reviewer", provider: "claude" },
    { ...agentConfig, id: "empty", name: "Empty", systemPrompt: "" },
  ]) });
  const raw = await app.rpcRaw(listAgentConfigsRpc.name, {});
  assert.deepEqual(raw, { status: "ready", agentConfigs: [
    { id: agentConfig.id, name: agentConfig.name, provider, matchable: false, reason: "ambiguous" },
    { id: "longer", name: "Longer", provider, matchable: false, reason: "ambiguous" },
    { id: "equal", name: "Equal", provider, matchable: false, reason: "ambiguous" },
    { id: "different-provider", name: "Claude reviewer", provider: "claude", matchable: true },
    { id: "empty", name: "Empty", provider, matchable: false, reason: "noSystemPrompt" },
  ] });
  assert.deepEqual(listAgentConfigsRpc.output.parse(raw), raw);
  assert.doesNotMatch(JSON.stringify(raw), /fixture-private|systemPrompt|options|env/);

  const created = await app.createSession();
  assert.deepEqual(created?.metadata?.[SESSION_DISABLED_KEY], profiles[1].disabled);
  assert.deepEqual((await app.open({ metadata: created?.metadata }))?.mcpServers, { static: staticEntry.config });
});

test("saves and applies a Provider default for a custom Provider ID", async (t) => {
  const customProvider = "custom-cli";
  const values = schema.parse({
    ...defaultValues, providers: [customProvider], providerProfileDefaults: { [` ${customProvider} `]: profiles[1].id },
  });
  assert.deepEqual(values.providerProfileDefaults, { [customProvider]: profiles[1].id });
  assert.equal(schema.safeParse({ ...values, providerProfileDefaults: { " ": profiles[1].id } }).success, false);
  const app = await fixture(t, { values });
  const created = await app.createSession({ config: { cwd: "/tmp", provider: customProvider } });
  assert.deepEqual(created?.metadata?.[SESSION_DISABLED_KEY], profiles[1].disabled);
  assert.deepEqual((await app.open({ provider: customProvider, metadata: created?.metadata }))?.mcpServers, { static: staticEntry.config });
  assert.deepEqual((await app.record())?.profileSource, providerSource);
});

test("saving settings cleans only bindings that point to absent Profiles without changing the schema version", () => {
  assert.equal(switchboardSettings.version, 2);
  const before = schema.parse({ ...defaultValues, agentConfigBindings: { review: profiles[0].id, other: profiles[1].id },
    providerProfileDefaults: { claude: profiles[0].id, "custom-cli": profiles[0].id, codex: profiles[1].id } });
  // Paseo parses the next values with this schema immediately before persisting them.
  const saved = schema.parse({ ...before, profiles: [profiles[1]] });
  assert.deepEqual(saved.agentConfigBindings, { other: profiles[1].id });
  assert.deepEqual(saved.providerProfileDefaults, { codex: profiles[1].id });
  assert.deepEqual(schema.parse(saved), saved);
  assert.deepEqual(before.agentConfigBindings, { review: profiles[0].id, other: profiles[1].id });
});
