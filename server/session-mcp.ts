import { createHash } from "node:crypto";
import type { PluginHandlerContext, PluginSettings } from "@getpaseo/plugin/server";
import { COMPOSIO_SERVER_ID, type SessionMcpEntry, type SessionMcpPreview, type SessionMcpRecord, type SessionMcpSkipReason, type SessionProfileSource } from "../shared/session-mcp-contracts.ts";
import { isOAuthEntry, isRecord, type OAuthEntry, type SwitchboardValues, type switchboardSettings } from "../shared/switchboard.ts";
import { within } from "./oauth-runtime.ts";

const RECORD_LIMIT = 50;

type SessionMcpSnapshot<T extends SessionMcpPreview = SessionMcpPreview> = {
  display: T;
  fingerprints: ReadonlyMap<string, string>;
};

type OpenedSessionMcp = SessionMcpSnapshot<SessionMcpRecord> & { disabled: ReadonlySet<string> };

export class SessionMcpRecords {
  private records = new Map<string, OpenedSessionMcp>();
  private pendingSources = new Map<string, SessionProfileSource>();
  private stopped = false;

  // The SDK exposes agentId only at open. The existing composer tag links a creation to its first open.
  rememberProfileSource(tag: string, source: SessionProfileSource) {
    if (this.stopped) return;
    this.pendingSources.set(tag, source);
    if (this.pendingSources.size > RECORD_LIMIT) this.pendingSources.delete(this.pendingSources.keys().next().value!);
  }

  takeProfileSource(tag: unknown) {
    if (typeof tag !== "string") return undefined;
    const source = this.pendingSources.get(tag);
    this.pendingSources.delete(tag);
    return source;
  }

  save(agentId: string, record: OpenedSessionMcp) {
    if (this.stopped) return;
    this.records.delete(agentId);
    this.records.set(agentId, record);
    if (this.records.size > RECORD_LIMIT) this.records.delete(this.records.keys().next().value!);
  }

  get(agentId: string) {
    return this.records.get(agentId) ?? null;
  }

  stop() {
    this.stopped = true;
    this.records.clear();
    this.pendingSources.clear();
  }
}

export async function readSessionSettings(settings: PluginSettings<typeof switchboardSettings.schema>) {
  try {
    const current = await within(settings.read(), 3_000);
    return current.status === "ready" ? current.values : undefined;
  } catch {
    return undefined;
  }
}

export async function readSessionAgent(paseo: PluginHandlerContext["paseo"], agentId: string) {
  try {
    const snapshot = await within(paseo.agents.ref(agentId).refresh(), 3_000);
    return snapshot?.agent;
  } catch {
    return undefined;
  }
}

type ManagedSkipReasons = {
  oauth: (entry: OAuthEntry) => SessionMcpSkipReason | undefined;
  composio: (name: string) => SessionMcpSkipReason | undefined;
};

export function describeSessionMcp(
  provider: string, values: SwitchboardValues | undefined, disabled: ReadonlySet<string>, managed: ManagedSkipReasons,
): SessionMcpSnapshot {
  const fingerprints = new Map<string, string>();
  if (!values) return { display: { provider, entries: [], reason: "settingsUnavailable" }, fingerprints };
  function describeEntry(
    id: string, name: string, kind: SessionMcpEntry["kind"], reason: SessionMcpSkipReason | undefined, launch: object = {},
  ): SessionMcpEntry {
    if (reason) return { id, name, kind, status: "skipped", reason };
    fingerprints.set(JSON.stringify([kind, id, name]), launchFingerprint(launch));
    return { id, name, kind, status: "injected" };
  }

  const providerDisabled = !values.providers.includes(provider);
  function disabledReason(id: string, enabled: boolean): SessionMcpSkipReason | undefined {
    if (disabled.has(id)) return "sessionDisabled";
    if (providerDisabled) return "providerDisabled";
    if (!enabled) return "entryDisabled";
  }
  const entries = values.servers.map((entry) => {
    const reason = disabledReason(entry.id, entry.enabled);
    // The gateway reads OAuth URLs and headers for each request. Only alwaysLoad is passed at launch.
    return isOAuthEntry(entry)
      ? describeEntry(entry.id, entry.name, "oauth", reason ?? managed.oauth(entry), { alwaysLoad: entry.config.alwaysLoad })
      : describeEntry(entry.id, entry.name, "static", reason, entry.config);
  });
  const composio = values.composio;
  if (composio) {
    entries.push(describeEntry(COMPOSIO_SERVER_ID, composio.name, "composio",
      disabledReason(COMPOSIO_SERVER_ID, composio.enabled) ?? managed.composio(composio.name)));
  }
  return {
    display: providerDisabled ? { provider, entries, reason: "providerDisabled" } : { provider, entries },
    fingerprints,
  };
}

function launchFingerprint(config: object) {
  const normalized = JSON.stringify(config, (_key, value: unknown) => isRecord(value)
    ? Object.fromEntries(Object.keys(value).sort().map((key) => [key, value[key]]))
    : value);
  return createHash("sha256").update(normalized).digest("hex");
}

export function sessionMcpChanged(record: SessionMcpSnapshot | null, preview: SessionMcpSnapshot | null): boolean {
  if (!record || !preview || preview.display.reason === "settingsUnavailable") return false;
  const before = record.fingerprints;
  const now = preview.fingerprints;
  return before.size !== now.size || [...before].some(([key, fingerprint]) => now.get(key) !== fingerprint);
}
