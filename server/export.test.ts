import assert from "node:assert/strict";
import { test } from "node:test";
import { parse as parseToml } from "smol-toml";
import type { ExportFormat } from "../shared/connection-contracts.ts";
import { switchboardSettings } from "../shared/switchboard.ts";
import { exportConfiguration } from "./export.ts";

const local = { command: "node", args: ["server.js", "a b"], env: { API_KEY: "fixture-env", SPECIAL: 'line\nquote"' } };
const remote = { url: "https://example.test/mcp", headers: { "X-API-Key": "fixture-header" } };
const legacy = { url: "https://example.test/sse", headers: { Authorization: "fixture-sse" } };
const values = switchboardSettings.schema.parse({
  servers: [
    { id: "local", name: "local", enabled: true, config: { type: "stdio", ...local, alwaysLoad: true } },
    { id: "remote", name: "remote", enabled: true, config: { type: "http", ...remote, alwaysLoad: false } },
    { id: "legacy", name: "legacy", enabled: true, config: { type: "sse", ...legacy, alwaysLoad: true } },
    { id: "disabled", name: "disabled", enabled: false, config: { type: "stdio", command: "fixture-disabled" } },
  ],
});

test("Claude JSON snapshot includes all three static transports and drops alwaysLoad", () => {
  assert.deepEqual(exportConfiguration(values, "claude"), {
    text: JSON.stringify({ mcpServers: {
      local: { type: "stdio", ...local },
      remote: { type: "http", ...remote },
      legacy: { type: "sse", ...legacy },
    } }, null, 2),
    containsSecrets: true,
    skipped: [],
    notes: [],
  });
});

test("Codex TOML snapshot round trips and reports the skipped SSE entry", () => {
  const result = exportConfiguration(values, "codex");
  assert.deepEqual(result, {
    text: String.raw`[mcp_servers.local]
command = "node"
args = [ "server.js", "a b" ]

[mcp_servers.local.env]
API_KEY = "fixture-env"
SPECIAL = "line\nquote\""

[mcp_servers.remote]
url = "https://example.test/mcp"

[mcp_servers.remote.http_headers]
X-API-Key = "fixture-header"
`,
    containsSecrets: true,
    skipped: [{ name: "legacy", reason: "exportCodexSse" }],
    notes: [],
  });
  assert.deepEqual(JSON.parse(JSON.stringify(parseToml(result.text))), {
    mcp_servers: { local, remote: { url: remote.url, http_headers: remote.headers } },
  });
});

test("Antigravity JSON snapshot omits transport names and reports the skipped SSE entry", () => {
  assert.deepEqual(exportConfiguration(values, "antigravity"), {
    text: JSON.stringify({ mcpServers: { local, remote } }, null, 2),
    containsSecrets: true,
    skipped: [{ name: "legacy", reason: "exportAntigravitySse" }],
    notes: [],
  });
});

test("only exported headers and env influence containsSecrets", () => {
  const servers = [
    { id: "plain", name: "plain", enabled: true, config: { type: "stdio", command: "node" } },
    { id: "disabled", name: "disabled", enabled: false, config: { type: "http", ...remote } },
    { id: "legacy", name: "legacy", enabled: true, config: { type: "sse", ...legacy } },
  ];
  const mixed = switchboardSettings.schema.parse({ servers });
  for (const format of ["claude", "codex", "antigravity"] satisfies ExportFormat[]) {
    assert.equal(exportConfiguration(mixed, format).containsSecrets, format === "claude");
    assert.equal(exportConfiguration({ ...mixed, servers: [] }, format).containsSecrets, false);
  }
});
