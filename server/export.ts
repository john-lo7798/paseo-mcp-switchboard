import { stringify } from "smol-toml";
import type { ExportFormat, ExportResult } from "../shared/connection-contracts.ts";
import { isOAuthEntry, type SwitchboardValues } from "../shared/switchboard.ts";

export function exportConfiguration(values: SwitchboardValues, format: ExportFormat, serverIds: readonly string[]): ExportResult {
  const selectedIds = new Set(serverIds);
  const entries: [string, object][] = [];
  const skipped: ExportResult["skipped"] = [];
  const notes: ExportResult["notes"] = [];
  let containsSecrets = false;
  if (values.composio?.enabled) skipped.push({ name: values.composio.name, reason: "exportComposio" });

  for (const entry of values.servers) {
    const { id, name, config } = entry;
    if (!selectedIds.has(id)) continue;
    if (config.type === "sse" && format !== "claude") {
      skipped.push({ name, reason: format === "codex" ? "exportCodexSse" : "exportAntigravitySse" });
      continue;
    }

    const transport = format === "claude" ? { type: config.type } : {};
    if (isOAuthEntry(entry)) {
      entries.push([name, { ...transport, url: entry.config.url }]);
      notes.push({ name, note: format === "claude" ? "exportOAuthClaude"
        : format === "codex" ? "exportOAuthCodex" : "exportOAuthAntigravity" });
      continue;
    }
    if (config.type === "stdio") {
      const { command, args, env } = config;
      containsSecrets ||= env !== undefined;
      entries.push([name, { ...transport, command, ...(args && { args }), ...(env && { env }) }]);
    } else {
      const { url, headers } = config;
      containsSecrets ||= headers !== undefined;
      const headerField = format === "codex" ? "http_headers" : "headers";
      entries.push([name, { ...transport, url, ...(headers && { [headerField]: headers }) }]);
    }
  }

  const mcpServers = Object.fromEntries(entries);
  const text = format === "codex"
    ? stringify({ mcp_servers: mcpServers })
    : JSON.stringify({ mcpServers }, null, 2);
  return { text, containsSecrets, skipped, notes };
}
