import assert from "node:assert/strict";
import type { PluginHandlerContext, PluginServerContext, PluginSessionOpenRequest, PluginSettingsState } from "@getpaseo/plugin/server";
import type { ZodType } from "zod";
import contribute from "../../index.server.ts";
import { prepareTestRpc, testSubscription, type ProbeResult } from "../../shared/connection-contracts.ts";
import type { McpServerConfig, switchboardSettings } from "../../shared/switchboard.ts";

export type SettingsRead = () => Promise<PluginSettingsState<typeof switchboardSettings.schema> | { status: "invalid" }>;
export type AgentRead = (agentId: string) => Promise<{ provider: string; labels: Record<string, string> } | null>;
type OpenHook = (input: { request: PluginSessionOpenRequest }) => Promise<{ mcpServers: Record<string, McpServerConfig> } | undefined>;
type Handler = (input: unknown, context: PluginHandlerContext & { signal?: AbortSignal; push?: (event: ProbeResult) => Promise<void> }) => unknown;

export function startPlugin(home: string, read: SettingsRead, readAgent: AgentRead = async () => ({ provider: "codex", labels: {} })) {
  const handlers = new Map<string, Handler>();
  let hook: OpenHook | undefined;
  const previous = process.env.PASEO_HOME;
  process.env.PASEO_HOME = home;
  let cleanup: ReturnType<typeof contribute>;
  try {
    cleanup = contribute({
      registerSettings: () => ({ read }),
      addHook(name: string, callback: OpenHook) {
        assert.equal(name, "agent.open.before");
        hook = callback;
        return () => {};
      },
      handle: (method: { name: string }, handler: Handler) => { handlers.set(method.name, handler); },
    } as unknown as PluginServerContext);
  } finally {
    if (previous === undefined) delete process.env.PASEO_HOME;
    else process.env.PASEO_HOME = previous;
  }
  assert.ok(hook);
  const paseo = {
    agents: { ref: (agentId: string) => ({ async refresh() {
      const agent = await readAgent(agentId);
      return agent ? { agent } : null;
    } }) },
  } as unknown as PluginHandlerContext["paseo"];
  const rpcRaw = (name: string, input: unknown) => handlers.get(name)!(input, { paseo });
  return {
    cleanup, handlers, hook, rpcRaw,
    async rpc<T>(contract: { name: string; output: ZodType<T> }, input: unknown) {
      return contract.output.parse(await rpcRaw(contract.name, input));
    },
    async probe(name: string) {
      const { ticket } = prepareTestRpc.output.parse(await rpcRaw(prepareTestRpc.name, { name, revision: "saved" }));
      const events: ProbeResult[] = [];
      await handlers.get(testSubscription.name)!({ ticket }, {
        paseo, signal: new AbortController().signal, push: async (event) => { events.push(testSubscription.event.parse(event)); },
      });
      return events;
    },
  };
}
