import { randomBytes } from "node:crypto";
import type { RpcOutput } from "@getpaseo/plugin";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { autoProfile, describeAgentConfigs, readAgentConfigs } from "./server/agent-configs.ts";
import { exportConfiguration } from "./server/export.ts";
import { findNativeConflicts, listNativeMcp } from "./server/native-conflicts.ts";
import { registerOAuth, within } from "./server/oauth-runtime.ts";
import { registerProbes } from "./server/probe-runs.ts";
import { describeSessionMcp, readSessionAgent, readSessionSettings, sessionMcpChanged, SessionMcpRecords } from "./server/session-mcp.ts";
import { listAgentConfigsRpc } from "./shared/agent-config-contracts.ts";
import { exportRpc } from "./shared/connection-contracts.ts";
import { COMPOSIO_SERVER_ID, parseSessionDisabled, SESSION_DISABLED_KEY, SESSION_TAG_KEY, sessionMcpRpc, type SessionMcpPreview } from "./shared/session-mcp-contracts.ts";
import { isBotSession, isOAuthEntry, nativeConflictsRpc, selectInjection, shouldSkipInjection, switchboardSettings, type McpServerConfig, type SwitchboardValues } from "./shared/switchboard.ts";

function hasEnabledManaged(values: SwitchboardValues) {
  return values.composio?.enabled || values.servers.some((entry) => entry.enabled && isOAuthEntry(entry));
}

function sessionInjectionValues(values: SwitchboardValues, disabled: ReadonlySet<string>): SwitchboardValues {
  return {
    ...values,
    servers: values.servers.filter(({ id }) => !disabled.has(id)),
    composio: disabled.has(COMPOSIO_SERVER_ID) ? undefined : values.composio,
  };
}

export default function contribute(server: PluginServerContext) {
  const settings = server.registerSettings(switchboardSettings);
  server.handle(nativeConflictsRpc, ({ names }) => findNativeConflicts(names));
  const managed = registerOAuth(server, settings);
  const records = new SessionMcpRecords();
  server.handle(listAgentConfigsRpc, async (_input, { paseo }): Promise<RpcOutput<typeof listAgentConfigsRpc>> => {
    const configs = await readAgentConfigs(paseo);
    return configs === undefined
      ? { status: "error", error: "agentConfigsUnavailable" }
      : { status: "ready", agentConfigs: describeAgentConfigs(configs) };
  });
  server.handle(sessionMcpRpc, async ({ agentId, provider, cwd, disabled }, { paseo }) => {
    const agent = agentId === undefined ? undefined : await readSessionAgent(paseo, agentId);
    const botPreview: SessionMcpPreview | null = agent && isBotSession(agent.labels)
      ? { provider: agent.provider, entries: [], reason: "botSession" } : null;
    const previous = agentId === undefined || botPreview ? null : records.get(agentId);
    let current = null;
    if (!botPreview && provider !== undefined && (agentId === undefined || agent)) {
      const values = await readSessionSettings(settings);
      const sessionDisabled = previous?.disabled ?? new Set(disabled);
      const availability = values?.providers.includes(provider) && hasEnabledManaged(sessionInjectionValues(values, sessionDisabled))
        ? await managed.localAvailability() : undefined;
      current = describeSessionMcp(provider, values, sessionDisabled, {
        oauth: (entry) => availability?.oauth(entry) ? undefined : "oauthUnavailable",
        composio: () => availability?.composio() ? undefined : "composioUnavailable",
      });
    }
    const record = previous?.display ?? null;
    const preview = botPreview ?? current?.display ?? null;
    const entries = preview && preview.reason !== "settingsUnavailable" ? preview.entries : record?.entries;
    return sessionMcpRpc.output.parse({
      record,
      preview,
      native: await listNativeMcp(botPreview?.provider ?? provider ?? record?.provider, cwd, entries?.map(({ name }) => name) ?? []),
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

  const removeCreateHook = server.addHook("agent.create.before", async ({ request }, { paseo }) => {
    try {
      const metadata = request.metadata ?? {};
      const existingTag = metadata[SESSION_TAG_KEY];
      records.takeProfileSource(existingTag);
      if (Object.hasOwn(metadata, SESSION_DISABLED_KEY)) return;
      const values = await readSessionSettings(settings);
      if (!values) return;
      const applied = await autoProfile(request.config, values, paseo);
      if (!applied) return;

      const tag = typeof existingTag === "string" && existingTag.length > 0
        ? existingTag : `sb-${Date.now().toString(36)}-${randomBytes(8).toString("hex")}`;
      const disabled = [...applied.profile.disabled];
      records.rememberProfileSource(tag, applied.source);
      return { ...request, metadata: { ...metadata, [SESSION_DISABLED_KEY]: disabled, [SESSION_TAG_KEY]: tag } };
    } catch {
      // Failures must not interrupt agent creation or expose configuration values.
    }
  });

  const removeOpenHook = server.addHook("agent.open.before", async ({ request }) => {
    // Bot labels are available here. Consume the pending source even when the open is skipped.
    const profileSource = request.reason === "create" && request.purpose === "interactive"
      ? records.takeProfileSource(request.metadata?.[SESSION_TAG_KEY])
      : records.get(request.agentId)?.display.profileSource;
    if (shouldSkipInjection(request)) return;

    let values: SwitchboardValues | undefined;
    let disabled: ReadonlySet<string> = new Set();
    let managedReady = false;
    let mcpServers: Record<string, McpServerConfig> | undefined;
    try {
      disabled = new Set(parseSessionDisabled(request.metadata?.[SESSION_DISABLED_KEY]));
      values = await readSessionSettings(settings);
      if (!values) {
        console.error("[mcp-switchboard] Skipping MCP injection: settings are unavailable or invalid.");
        return;
      }
      if (!values.providers.includes(request.provider)) return;
      const injectionValues = sessionInjectionValues(values, disabled);
      if (hasEnabledManaged(injectionValues)) {
        try {
          await within(managed.gateway.ensureListening(), 2_000);
          managedReady = true;
        } catch {
          // Static entries do not need the gateway.
        }
      }
      mcpServers = selectInjection(request, injectionValues, (entry) => {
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
      const composio = injectionValues.composio;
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
        const snapshot = describeSessionMcp(request.provider, values, disabled, {
          oauth: ({ name }) => injected(name) ? undefined : managedReady ? "oauthUnavailable" : "gatewayUnavailable",
          composio: (name) => injected(name) ? undefined : managedReady ? "composioUnavailable" : "gatewayUnavailable",
        });
        records.save(request.agentId, {
          ...snapshot,
          disabled,
          display: {
            ...snapshot.display, openedAt: Date.now(), openReason: request.reason,
            ...(profileSource ? { profileSource } : {}),
          },
        });
      } catch {
        // A best-effort display record must never affect the hook result.
      }
    }
  });
  return async () => {
    removeCreateHook();
    removeOpenHook();
    records.stop();
    await Promise.all([stopProbes(), managed.close()]);
  };
}
