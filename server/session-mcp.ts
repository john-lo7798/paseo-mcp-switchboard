import { createHash } from "node:crypto";
import type { PluginSettings } from "@getpaseo/plugin/server";
import type { SessionMcpEntry, SessionMcpPreview, SessionMcpRecord, SessionMcpSkipReason } from "../shared/session-mcp-contracts.ts";
import { isOAuthEntry, isRecord, type OAuthEntry, type SwitchboardValues, type switchboardSettings } from "../shared/switchboard.ts";
import { within } from "./oauth-runtime.ts";

const RECORD_LIMIT = 50;

type SessionMcpSnapshot<T extends SessionMcpPreview = SessionMcpPreview> = {
  display: T;
  fingerprints: ReadonlyMap<string, string>;
};

export class SessionMcpRecords {
  private records = new Map<string, SessionMcpSnapshot<SessionMcpRecord>>();
  private stopped = false;

  save(agentId: string, record: SessionMcpSnapshot<SessionMcpRecord>) {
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

type ManagedSkipReasons = {
  oauth: (entry: OAuthEntry) => SessionMcpSkipReason | undefined;
  composio: (name: string) => SessionMcpSkipReason | undefined;
};

export function describeSessionMcp(
  provider: string, values: SwitchboardValues | undefined, managed: ManagedSkipReasons,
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
  const disabledReason = (enabled: boolean) => providerDisabled ? "providerDisabled" : !enabled ? "entryDisabled" : undefined;
  const entries = values.servers.map((entry) => {
    const disabled = disabledReason(entry.enabled);
    // The gateway reads OAuth URLs and headers for each request. Only alwaysLoad is passed at launch.
    return isOAuthEntry(entry)
      ? describeEntry(entry.id, entry.name, "oauth", disabled ?? managed.oauth(entry), { alwaysLoad: entry.config.alwaysLoad })
      : describeEntry(entry.id, entry.name, "static", disabled, entry.config);
  });
  const composio = values.composio;
  if (composio) {
    entries.push(describeEntry("composio", composio.name, "composio",
      disabledReason(composio.enabled) ?? managed.composio(composio.name)));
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
