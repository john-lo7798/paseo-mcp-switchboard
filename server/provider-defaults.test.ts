import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import type { PluginHookPayload } from "@getpaseo/plugin/server";
import { SESSION_DISABLED_KEY, SESSION_TAG_KEY, sessionMcpRpc } from "../shared/session-mcp-contracts.ts";
import { switchboardSettings, type SwitchboardValues } from "../shared/switchboard.ts";
import { baseRequest, staticEntry } from "./fixtures/oauth-runtime.ts";
import { oauthHome } from "./fixtures/oauth.ts";
import { startPlugin } from "./fixtures/plugin.ts";

const { schema } = switchboardSettings;
const provider = "codex";
const secondEntry = { ...staticEntry, id: "second", name: "second" };
const profiles = [
  { id: "review-mcp", name: "Review tools", disabled: [secondEntry.id] },
  { id: "default-mcp", name: "Codex tools", disabled: [secondEntry.id] },
];
const defaultValues = {
  profiles, servers: [staticEntry, secondEntry],
  providerProfileDefaults: { claude: profiles[0].id, codex: profiles[1].id },
};
const providerSource = { kind: "providerDefault", profileName: profiles[1].name };
type CreateRequest = PluginHookPayload<"agent.create.before">["request"];

async function fixture(t: TestContext, values: Partial<SwitchboardValues> = defaultValues) {
  const { home } = await oauthHome(t);
  const saved = { status: "ready" as const, values: schema.parse(values), revision: "saved" };
  const app = startPlugin(home, async () => saved);
  t.after(app.cleanup);
  return {
    ...app,
    createSession: (overrides: Partial<CreateRequest> = {}) => app.create({ request: {
      config: { cwd: "/tmp", provider }, workspaceId: null, ...overrides,
    } }),
    open: (overrides: Partial<typeof baseRequest> = {}) => app.hook({ request: {
      ...baseRequest, provider, reason: "create", ...overrides,
    } }),
    record: async (agentId = baseRequest.agentId) => (await app.rpc(sessionMcpRpc, { agentId })).record,
  };
}

test("applies the Provider default, preserves the composer tag and records only names on open and refresh", async (t) => {
  const app = await fixture(t);
  const metadata = { [SESSION_TAG_KEY]: "sb-existing-tag", otherPlugin: "fixture-private-metadata" };
  const config = { cwd: "/tmp", provider, systemPrompt: "fixture-private-system-prompt" };
  const created = await app.createSession({ metadata, config });
  assert.deepEqual(created?.metadata, { ...metadata, [SESSION_DISABLED_KEY]: profiles[1].disabled });
  assert.equal(Object.hasOwn(metadata, SESSION_DISABLED_KEY), false);
  const persisted = JSON.parse(JSON.stringify(created?.metadata));
  assert.deepEqual((await app.open({ metadata: persisted }))?.mcpServers, { static: staticEntry.config });
  const raw = await app.rpcRaw(sessionMcpRpc.name, { agentId: baseRequest.agentId });
  assert.deepEqual(sessionMcpRpc.output.parse(raw).record?.profileSource, providerSource);
  assert.doesNotMatch(JSON.stringify(raw), /fixture-private|default-mcp|sb-existing-tag/);
  await app.open({ reason: "refresh", metadata: persisted });
  assert.deepEqual((await app.record())?.profileSource, providerSource);
});

test("generates a composer tag for a Provider default when metadata has no tag", async (t) => {
  const app = await fixture(t);
  const created = await app.createSession();
  assert.deepEqual(created?.metadata?.[SESSION_DISABLED_KEY], profiles[1].disabled);
  assert.match(String(created?.metadata?.[SESSION_TAG_KEY]), /^sb-[a-z0-9]+-[a-z0-9]+$/);
  assert.deepEqual((await app.open({ metadata: created?.metadata }))?.mcpServers, { static: staticEntry.config });
  assert.deepEqual((await app.record())?.profileSource, providerSource);
});

test("manual metadata wins, including an explicit empty list, and no source is recorded", async (t) => {
  const app = await fixture(t);
  for (const disabled of [[staticEntry.id], [], null]) {
    const metadata = { [SESSION_DISABLED_KEY]: disabled, [SESSION_TAG_KEY]: "sb-existing-tag" };
    assert.equal(await app.createSession({ metadata }), undefined);
    assert.deepEqual(metadata[SESSION_DISABLED_KEY], disabled);
    const expected = disabled?.length ? { second: secondEntry.config }
      : { static: staticEntry.config, second: secondEntry.config };
    assert.deepEqual((await app.open({ metadata }))?.mcpServers, expected);
    assert.equal((await app.record())?.profileSource, undefined);
  }
});

test("a manual retry clears an automatic source left by a failed creation with the same tag", async (t) => {
  const app = await fixture(t);
  const draftMetadata = { [SESSION_TAG_KEY]: "sb-retry-tag" };
  const abandoned = await app.createSession({ metadata: draftMetadata });
  assert.deepEqual(abandoned?.metadata, { ...draftMetadata, [SESSION_DISABLED_KEY]: profiles[1].disabled });

  const metadata = { ...draftMetadata, [SESSION_DISABLED_KEY]: [staticEntry.id] };
  assert.equal(await app.createSession({ metadata }), undefined);
  assert.deepEqual((await app.open({ metadata }))?.mcpServers, { second: secondEntry.config });
  const record = await app.record();
  assert.ok(record);
  assert.equal(record.profileSource, undefined);
});

test("missing and deleted Provider defaults leave metadata alone and start with all servers on", async (t) => {
  const defaults: Record<string, string>[] = [{}, { [provider]: "deleted" }];
  for (const providerProfileDefaults of defaults) {
    const app = await fixture(t, { ...defaultValues, providerProfileDefaults });
    assert.equal(await app.createSession(), undefined);
    assert.deepEqual((await app.open())?.mcpServers, { static: staticEntry.config, second: secondEntry.config });
    assert.equal((await app.record())?.profileSource, undefined);
  }
});

test("a valid Provider default with an empty disabled list still records its source", async (t) => {
  const app = await fixture(t, { ...defaultValues, profiles: [profiles[0], { ...profiles[1], disabled: [] }] });
  const created = await app.createSession();
  assert.deepEqual(created?.metadata?.[SESSION_DISABLED_KEY], []);
  await app.open({ metadata: created?.metadata });
  assert.deepEqual((await app.record())?.profileSource, providerSource);
});

test("a Provider that has injection disabled keeps its default without applying it", async (t) => {
  const app = await fixture(t, { ...defaultValues, providers: ["claude"] });
  assert.equal(await app.createSession(), undefined);
  assert.equal(await app.open(), undefined);
  const record = await app.record();
  assert.equal(record?.reason, "providerDisabled");
  assert.equal(record?.profileSource, undefined);
});

test("concurrent creates with the same disabled list retain their sources when opened out of order", async (t) => {
  const app = await fixture(t);
  const [codex, claude] = await Promise.all([
    app.createSession(), app.createSession({ config: { cwd: "/tmp", provider: "claude" } }),
  ]);
  assert.ok(codex?.metadata && claude?.metadata);
  assert.notEqual(codex.metadata[SESSION_TAG_KEY], claude.metadata[SESSION_TAG_KEY]);
  await app.open({ agentId: "claude", provider: "claude", metadata: claude.metadata });
  await app.open({ agentId: "codex", metadata: codex.metadata });
  assert.deepEqual((await app.record("codex"))?.profileSource, providerSource);
  assert.deepEqual((await app.record("claude"))?.profileSource, { kind: "providerDefault", profileName: profiles[0].name });
});

test("a Bot's first open skips injection and consumes its pending source without recording it", async (t) => {
  const app = await fixture(t);
  const created = await app.createSession();
  assert.ok(created?.metadata);
  assert.deepEqual(created.metadata[SESSION_DISABLED_KEY], profiles[1].disabled);
  assert.equal(await app.open({ labels: { "paseo-bots.bot": "" }, metadata: created.metadata }), undefined);
  assert.equal(await app.record(), null);
  await app.open({ agentId: "another-agent", metadata: created.metadata });
  assert.equal((await app.record("another-agent"))?.profileSource, undefined);
});

test("saves and applies a Provider default for a custom Provider ID", async (t) => {
  const customProvider = "custom-cli";
  const values = schema.parse({
    ...defaultValues, providers: [customProvider], providerProfileDefaults: { [` ${customProvider} `]: profiles[1].id },
  });
  assert.deepEqual(values.providerProfileDefaults, { [customProvider]: profiles[1].id });
  assert.equal(schema.safeParse({ ...values, providerProfileDefaults: { " ": profiles[1].id } }).success, false);
  const app = await fixture(t, values);
  const created = await app.createSession({ config: { cwd: "/tmp", provider: customProvider } });
  assert.deepEqual(created?.metadata?.[SESSION_DISABLED_KEY], profiles[1].disabled);
  assert.deepEqual((await app.open({ provider: customProvider, metadata: created?.metadata }))?.mcpServers, { static: staticEntry.config });
  assert.deepEqual((await app.record())?.profileSource, providerSource);
});
