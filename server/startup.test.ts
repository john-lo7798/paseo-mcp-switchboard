import assert from "node:assert/strict";
import { mkdtemp, rmdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import type { PluginServerContext, PluginSessionOpenRequest, PluginSettingsState } from "@getpaseo/plugin/server";
import contribute from "../index.server.ts";
import { switchboardSettings } from "../shared/switchboard.ts";

const home = await mkdtemp(join(tmpdir(), "switchboard-startup-"));
process.env.PASEO_HOME = home;
after(() => rmdir(home));

type SettingsRead = () => Promise<PluginSettingsState<typeof switchboardSettings.schema>>;
type OpenHook = (payload: { request: PluginSessionOpenRequest }) => Promise<unknown>;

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

function registerHook(read: SettingsRead): OpenHook {
  let hook: OpenHook | undefined;
  contribute({
    registerSettings: () => ({ read }),
    handle() {},
    addHook(name: string, handler: OpenHook) {
      assert.equal(name, "agent.open.before");
      hook = handler;
      return () => {};
    },
  } as unknown as PluginServerContext);
  assert.ok(hook);
  return hook;
}

test("the registered hook reads current settings on every open and merges its own servers", async () => {
  const config = { type: "stdio", command: "example" } as const;
  let values = switchboardSettings.schema.parse({
    servers: [{ name: "example", enabled: true, config }],
  });
  const open = registerHook(async () => ({ status: "ready", revision: "revision", values }));
  assert.deepEqual(await open({ request }), {
    ...request,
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
  const log = t.mock.method(console, "error", () => {});
  const invalid = registerHook(async () => ({ status: "invalid", revision: "revision", error: "fixture-secret" }));
  const rejected = registerHook(async () => { throw new Error("fixture-secret"); });
  assert.equal(await invalid({ request }), undefined);
  assert.equal(await rejected({ request }), undefined);

  t.mock.timers.enable({ apis: ["setTimeout"] });
  const stalled = registerHook(() => new Promise(() => {}))({ request });
  t.mock.timers.tick(3_000);
  assert.equal(await stalled, undefined);
  assert.equal(log.mock.callCount(), 3);
  assert.doesNotMatch(JSON.stringify(log.mock.calls.map(({ arguments: args }) => args)), /fixture-secret/);
});
