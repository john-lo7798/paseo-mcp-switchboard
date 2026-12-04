import assert from "node:assert/strict";
import { mkdtemp, rmdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import type { PluginSessionOpenRequest } from "@getpaseo/plugin/server";
import { sessionMcpRpc } from "../shared/session-mcp-contracts.ts";
import { switchboardSettings } from "../shared/switchboard.ts";
import { startPlugin, type SettingsRead } from "./fixtures/plugin.ts";

const home = await mkdtemp(join(tmpdir(), "switchboard-startup-"));
after(() => rmdir(home));

const request: PluginSessionOpenRequest = {
  agentId: "agent",
  workspaceId: null,
  provider: "codex",
  cwd: "/tmp",
  reason: "resume",
  purpose: "interactive",
  title: null,
  background: false,
  labels: {},
  metadata: {},
  tools: [],
  env: {},
  mcpServers: { existing: { type: "stdio", command: "existing" } },
};

function registerHook(read: SettingsRead) {
  return startPlugin(home, read).hook;
}

test("the registered hook reads current settings on every open and merges its own servers", async () => {
  const config = { type: "stdio", command: "example" } as const;
  let values = switchboardSettings.schema.parse({
    servers: [{ id: "example", name: "example", enabled: true, config }],
  });
  const open = registerHook(async () => ({ status: "ready", revision: "revision", values }));
  const { metadata: _metadata, ...openRequest } = request;
  assert.deepEqual(await open({ request: { ...request, metadata: { mcpSwitchboardTag: "tag" } } }), {
    ...openRequest,
    mcpServers: { ...request.mcpServers, example: config },
  });
  values = switchboardSettings.schema.parse({});
  assert.equal(await open({ request }), undefined);
});

test("history and Bots opens do not read settings", async (t) => {
  const read = t.mock.fn(async () => ({
    status: "ready" as const,
    revision: "revision",
    values: switchboardSettings.schema.parse({}),
  }));
  const open = registerHook(read);

  assert.equal(await open({ request: { ...request, purpose: "history" } }), undefined);
  assert.equal(await open({ request: { ...request, labels: { "paseo-bots.bot": "" } } }), undefined);
  assert.equal(read.mock.callCount(), 0);
  await open({ request });
  assert.equal(read.mock.callCount(), 1);
});

test("the hook skips failed, invalid and stalled reads without logging settings content", async (t) => {
  const openRequest = { ...request, provider: "fixture-provider" };
  const log = t.mock.method(console, "error", () => {});
  const invalid = startPlugin(home, async () => ({ status: "invalid", revision: "revision", error: "fixture-secret" }));
  const rejected = startPlugin(home, async () => { throw new Error("fixture-secret"); });
  const stalled = startPlugin(home, () => new Promise(() => {}));
  assert.equal(await invalid.hook({ request: openRequest }), undefined);
  assert.equal(await rejected.hook({ request: openRequest }), undefined);

  t.mock.timers.enable({ apis: ["setTimeout"] });
  const opening = stalled.hook({ request: openRequest });
  t.mock.timers.tick(3_000);
  assert.equal(await opening, undefined);
  for (const app of [invalid, rejected, stalled]) {
    const result = await app.rpc(sessionMcpRpc, { agentId: request.agentId });
    assert.equal(result.record?.reason, "settingsUnavailable");
    assert.deepEqual(result.record?.entries, []);
    assert.doesNotMatch(JSON.stringify(result), /fixture-secret/);
  }
  const draft = await invalid.rpc(sessionMcpRpc, { provider: openRequest.provider });
  assert.deepEqual(draft.preview, { provider: openRequest.provider, entries: [], reason: "settingsUnavailable" });
  const calls = log.mock.calls.map(({ arguments: args }) => args);
  assert.equal(calls.filter(([message]) => String(message).startsWith("[mcp-switchboard]")).length, 3);
  assert.doesNotMatch(JSON.stringify(calls), /fixture-secret/);
});
