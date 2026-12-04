import type { PluginServerContext } from "@getpaseo/plugin/server";
import { exportConfiguration } from "./server/export.ts";
import { findNativeConflicts, listNativeMcp } from "./server/native-conflicts.ts";
import { registerOAuth, within } from "./server/oauth-runtime.ts";
import { registerProbes } from "./server/probe-runs.ts";
import { describeSessionMcp, readSessionSettings, sessionMcpChanged, SessionMcpRecords } from "./server/session-mcp.ts";
import { exportRpc } from "./shared/connection-contracts.ts";
import { sessionMcpRpc } from "./shared/session-mcp-contracts.ts";
import { isOAuthEntry, nativeConflictsRpc, selectInjection, shouldSkipInjection, switchboardSettings, type McpServerConfig, type SwitchboardValues } from "./shared/switchboard.ts";

function hasEnabledManaged(values: SwitchboardValues) {
  return values.composio?.enabled || values.servers.some((entry) => entry.enabled && isOAuthEntry(entry));
}

export default function contribute(server: PluginServerContext) {
  const settings = server.registerSettings(switchboardSettings);
  server.handle(nativeConflictsRpc, ({ names }) => findNativeConflicts(names));
  const managed = registerOAuth(server, settings);
  const records = new SessionMcpRecords();
  server.handle(sessionMcpRpc, async ({ agentId, provider, cwd }) => {
    const previous = agentId === undefined ? null : records.get(agentId);
    let current = null;
    if (provider !== undefined) {
      const values = await readSessionSettings(settings);
      const availability = values?.providers.includes(provider) && hasEnabledManaged(values)
        ? await managed.localAvailability() : undefined;
      current = describeSessionMcp(provider, values, {
        oauth: (entry) => availability?.oauth(entry) ? undefined : "oauthUnavailable",
        composio: () => availability?.composio() ? undefined : "composioUnavailable",
      });
    }
    const record = previous?.display ?? null;
    const preview = current?.display ?? null;
    const entries = preview && preview.reason !== "settingsUnavailable" ? preview.entries : record?.entries;
    return sessionMcpRpc.output.parse({
      record,
      preview,
      native: await listNativeMcp(provider ?? record?.provider, cwd, entries?.map(({ name }) => name) ?? []),
      changedSinceOpen: sessionMcpChanged(previous, current),
    });
  });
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

    let values: SwitchboardValues | undefined;
    let managedReady = false;
    let mcpServers: Record<string, McpServerConfig> | undefined;
    try {
      values = await readSessionSettings(settings);
      if (!values) {
        console.error("[mcp-switchboard] Skipping MCP injection: settings are unavailable or invalid.");
        return;
      }
      if (!values.providers.includes(request.provider)) return;
      if (hasEnabledManaged(values)) {
        try {
          await within(managed.gateway.ensureListening(), 2_000);
          managedReady = true;
        } catch {
          // Static entries do not need the gateway.
        }
      }
      mcpServers = selectInjection(request, values, (entry) => {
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
      const composio = values.composio;
      if (managedReady && composio?.enabled) {
        try {
          const config = managed.gateway.resolveComposio(request.agentId);
          if (config) mcpServers = { ...mcpServers, [composio.name]: config };
        } catch {
          console.error("[switchboard] composio unavailable");
        }
      }
      if (mcpServers) {
        const { metadata: _metadata, ...open } = request;
        return { ...open, mcpServers: { ...request.mcpServers, ...mcpServers } };
      }
    } catch {
      console.error("[mcp-switchboard] injectionUnavailable");
    } finally {
      try {
        const injected = (name: string) => mcpServers !== undefined && Object.hasOwn(mcpServers, name);
        const snapshot = describeSessionMcp(request.provider, values, {
          oauth: ({ name }) => injected(name) ? undefined : managedReady ? "oauthUnavailable" : "gatewayUnavailable",
          composio: (name) => injected(name) ? undefined : managedReady ? "composioUnavailable" : "gatewayUnavailable",
        });
        records.save(request.agentId, {
          ...snapshot,
          display: { ...snapshot.display, openedAt: Date.now(), openReason: request.reason },
        });
      } catch {
        // A best-effort display record must never affect the hook result.
      }
    }
  });
  return async () => {
    removeOpenHook();
    records.stop();
    await Promise.all([stopProbes(), managed.close()]);
  };
}
