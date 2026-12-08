import assert from "node:assert/strict";
import { test } from "node:test";
import { parse as parseToml } from "smol-toml";
import { exportRpc, type ExportFormat } from "../shared/connection-contracts.ts";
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
const defaultIds = ["local", "remote", "legacy"];

test("Claude JSON snapshot includes all three static transports and drops alwaysLoad", () => {
  assert.deepEqual(exportConfiguration(values, "claude", defaultIds), {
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
  const result = exportConfiguration(values, "codex", defaultIds);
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
  assert.deepEqual(exportConfiguration(values, "antigravity", defaultIds), {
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
    assert.equal(exportConfiguration(mixed, format, ["plain", "legacy"]).containsSecrets, format === "claude");
    assert.equal(exportConfiguration({ ...mixed, servers: [] }, format, ["plain", "legacy"]).containsSecrets, false);
  }
});

test("only selected servers contribute to the export and its metadata", () => {
  const selected = switchboardSettings.schema.parse({
    ...values,
    servers: [...values.servers, {
      id: "managed", name: "managed", enabled: true, auth: "oauth", config: { type: "http", url: "https://example.test/oauth" },
    }],
  });
  assert.deepEqual(exportConfiguration(selected, "codex", ["disabled", "unknown"]), {
    text: '[mcp_servers.disabled]\ncommand = "fixture-disabled"\n',
    containsSecrets: false,
    skipped: [],
    notes: [],
  });
});

test("selected servers use settings order in every format", () => {
  const ordered = switchboardSettings.schema.parse({
    servers: [
      { id: "first", name: "beta", enabled: true, config: { type: "http", ...remote } },
      { id: "second", name: "alpha", enabled: false, config: { type: "stdio", ...local } },
      { id: "third", name: "gamma", enabled: true, config: { type: "stdio", ...local } },
    ],
  });
  for (const format of ["claude", "codex", "antigravity"] satisfies ExportFormat[]) {
    const { text } = exportConfiguration(ordered, format, ["third", "second", "first"]);
    const names = format === "codex"
      ? [...text.matchAll(/^\[mcp_servers\.([^.\]]+)\]$/gm)].map((match) => match[1])
      : [...text.matchAll(/^ {4}"([^"]+)": \{/gm)].map((match) => match[1]);
    assert.deepEqual(names, ["beta", "alpha", "gamma"]);
  }
});

test("export RPC requires a nonempty list of server IDs", () => {
  assert.equal(exportRpc.input.safeParse({ format: "claude" }).success, false);
  assert.equal(exportRpc.input.safeParse({ format: "claude", serverIds: [] }).success, false);
  assert.equal(exportRpc.input.safeParse({ format: "claude", serverIds: ["local"] }).success, true);
});
