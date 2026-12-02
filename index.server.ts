import type { PluginServerContext } from "@getpaseo/plugin/server";
import { findNativeConflicts } from "./server/native-conflicts.ts";
import { nativeConflictsRpc, selectInjection, shouldSkipInjection, switchboardSettings } from "./shared/switchboard.ts";

export default function contribute(server: PluginServerContext) {
  const settings = server.registerSettings(switchboardSettings);
  server.handle(nativeConflictsRpc, ({ names }) => findNativeConflicts(names));

  return server.addHook("agent.open.before", async ({ request }) => {
    if (shouldSkipInjection(request)) return;

    // Give the settings read a shorter deadline than Paseo's agent-open hook.
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      const current = await Promise.race([
        settings.read(),
        new Promise<undefined>((resolve) => { timeout = setTimeout(() => resolve(undefined), 3_000); }),
      ]);
      if (current?.status === "ready") {
        const mcpServers = selectInjection(request, current.values);
        if (mcpServers) return { ...request, mcpServers: { ...request.mcpServers, ...mcpServers } };
      } else {
        console.error("[mcp-switchboard] Skipping MCP injection: settings are unavailable or invalid.");
      }
    } catch {
      console.error("[mcp-switchboard] Skipping MCP injection: settings could not be read.");
    } finally {
      clearTimeout(timeout);
    }
  });
}
