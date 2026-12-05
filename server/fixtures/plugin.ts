import assert from "node:assert/strict";
import type { PluginHandlerContext, PluginHookContext, PluginHookPayload, PluginHookResult, PluginServerContext, PluginSessionOpenRequest, PluginSettingsState } from "@getpaseo/plugin/server";
import type { ZodType } from "zod";
import contribute from "../../index.server.ts";
import { prepareTestRpc, testSubscription, type ProbeResult } from "../../shared/connection-contracts.ts";
import type { McpServerConfig, switchboardSettings } from "../../shared/switchboard.ts";

export type SettingsRead = () => Promise<PluginSettingsState<typeof switchboardSettings.schema> | { status: "invalid" }>;
export type AgentRead = (agentId: string) => Promise<{ provider: string; labels: Record<string, string> } | null>;
type OpenHook = (input: { request: PluginSessionOpenRequest }) => Promise<{ mcpServers: Record<string, McpServerConfig> } | undefined>;
type CreateHook = (input: PluginHookPayload<"agent.create.before">, context: PluginHookContext) => Promise<PluginHookResult<"agent.create.before">>;
type Handler = (input: unknown, context: PluginHandlerContext & { signal?: AbortSignal; push?: (event: ProbeResult) => Promise<void> }) => unknown;

export function startPlugin(
  home: string, read: SettingsRead,
  readAgent: AgentRead = async () => ({ provider: "codex", labels: {} }),
  readConfig: () => unknown = async () => ({ config: {} }),
) {
  const handlers = new Map<string, Handler>();
  let hook: OpenHook | undefined;
  let createHook: CreateHook | undefined;
  const previous = process.env.PASEO_HOME;
  process.env.PASEO_HOME = home;
  let cleanup: ReturnType<typeof contribute>;
  try {
    cleanup = contribute({
      registerSettings: () => ({ read }),
      addHook(name: string, callback: OpenHook | CreateHook) {
        if (name === "agent.create.before") createHook = callback as CreateHook;
        else {
          assert.equal(name, "agent.open.before");
          hook = callback as OpenHook;
        }
        return () => {};
      },
      handle: (method: { name: string }, handler: Handler) => { handlers.set(method.name, handler); },
    } as unknown as PluginServerContext);
  } finally {
    if (previous === undefined) delete process.env.PASEO_HOME;
    else process.env.PASEO_HOME = previous;
  }
  assert.ok(hook);
  const create = createHook;
  assert.ok(create);
  const paseo = {
    config: { get: readConfig },
    agents: { ref: (agentId: string) => ({ async refresh() {
      const agent = await readAgent(agentId);
      return agent ? { agent } : null;
    } }) },
  } as unknown as PluginHandlerContext["paseo"];
  const rpcRaw = (name: string, input: unknown) => handlers.get(name)!(input, { paseo });
  return {
    cleanup, handlers, hook, rpcRaw,
    create: (input: PluginHookPayload<"agent.create.before">) => create(input, { paseo, signal: new AbortController().signal }),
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
