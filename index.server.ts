import type { PluginServerContext } from "@getpaseo/plugin/server";
import { exportConfiguration } from "./server/export.ts";
import { findNativeConflicts } from "./server/native-conflicts.ts";
import { registerOAuth, within } from "./server/oauth-runtime.ts";
import { registerProbes } from "./server/probe-runs.ts";
import { exportRpc } from "./shared/connection-contracts.ts";
import { isOAuthEntry, nativeConflictsRpc, selectInjection, shouldSkipInjection, switchboardSettings } from "./shared/switchboard.ts";

export default function contribute(server: PluginServerContext) {
  const settings = server.registerSettings(switchboardSettings);
  server.handle(nativeConflictsRpc, ({ names }) => findNativeConflicts(names));
  const managed = registerOAuth(server, settings);
  const stopProbes = registerProbes(server, settings, async (entry) => {
    await within(managed.gateway.ensureListening(), 2_000);
    return entry ? managed.gateway.resolve(entry, "probe") : managed.gateway.resolveComposio("probe");
  });
  server.handle(exportRpc, async ({ format }) => {
    try {
      const saved = await settings.read();
      if (saved.status === "ready") return exportConfiguration(saved.values, format);
    } catch {
      // Settings and serializer errors can contain configuration values.
    }
    throw new Error("exportUnavailable");
  });

  const removeOpenHook = server.addHook("agent.open.before", async ({ request }) => {
    if (shouldSkipInjection(request)) return;

    // Give the settings read a shorter deadline than Paseo's agent-open hook.
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      const current = await Promise.race([
        settings.read(),
        new Promise<undefined>((resolve) => { timeout = setTimeout(() => resolve(undefined), 3_000); }),
      ]);
      if (current?.status === "ready") {
        clearTimeout(timeout);
        if (!current.values.providers.includes(request.provider)) return;
        let managedReady = false;
        if (current.values.composio?.enabled || current.values.servers.some((entry) => entry.enabled && isOAuthEntry(entry))) {
          managedReady = await within(managed.gateway.ensureListening(), 2_000).then(() => true, () => false);
        }
        const mcpServers = selectInjection(request, current.values, (entry) => {
          try {
            if (managedReady) {
              const config = managed.gateway.resolve(entry, request.agentId);
              if (config) return config;
            }
          } catch {
            // A managed entry must never prevent a static entry from being injected.
          }
          console.error("[mcp-switchboard] oauthSkipped", entry.name);
        });
        const composio = current.values.composio;
        if (managedReady && composio?.enabled) {
          try {
            const config = managed.gateway.resolveComposio(request.agentId);
            if (config) return { ...request, mcpServers: { ...request.mcpServers, ...mcpServers, [composio.name]: config } };
          } catch {
            console.error("[switchboard] composio unavailable");
          }
        }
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
  return async () => {
    removeOpenHook();
    await Promise.all([stopProbes(), managed.close()]);
  };
}
