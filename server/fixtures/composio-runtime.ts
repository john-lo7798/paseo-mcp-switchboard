import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import type { PluginSessionOpenRequest } from "@getpaseo/plugin/server";
import { switchboardSettings, type SwitchboardValues } from "../../shared/switchboard.ts";
import { startPlugin } from "./plugin.ts";

export const staticEntry = { id: "static", name: "static", enabled: true, config: { type: "http", url: "https://example.test" } } as const;
export const initial = { servers: [staticEntry], composio: { enabled: true, name: "composio" } };
const baseRequest: PluginSessionOpenRequest = {
  agentId: "test-agent", workspaceId: null, provider: "codex", cwd: "/tmp", reason: "resume", purpose: "interactive",
  title: null, background: false, labels: {}, metadata: {}, tools: [], env: {}, mcpServers: {},
};

export function gate() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

export function runtime(t: TestContext, home: string) {
  let values = switchboardSettings.schema.parse(initial);
  let beforeSettingsRead: (() => Promise<void>) | undefined;
  const { cleanup, hook, probe, rpc, rpcRaw } = startPlugin(home, async () => {
    await beforeSettingsRead?.();
    return { status: "ready", values, revision: "saved" };
  });
  t.after(cleanup);
  return {
    setValues(next: Partial<SwitchboardValues>) { values = switchboardSettings.schema.parse(next); },
    beforeSettingsRead(work: () => Promise<void>) { beforeSettingsRead = work; },
    open: (request: Partial<PluginSessionOpenRequest> = {}) => hook({ request: { ...baseRequest, ...request } }),
    rpcRaw, rpc,
    async probe(name = values.composio!.name) {
      return (await probe(name))[0];
    },
  };
}

type Runtime = ReturnType<typeof runtime>;
export async function gateway(app: Runtime, name = "composio") {
  const config = (await app.open())?.mcpServers[name];
  assert.ok(config?.type === "http");
  return config;
}

export function send(config: Awaited<ReturnType<typeof gateway>>, headers: Record<string, string> = {}, method = "tools/list") {
  return fetch(config.url, { method: "POST", headers: { ...config.headers, "Content-Type": "application/json", ...headers },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method }) });
}
