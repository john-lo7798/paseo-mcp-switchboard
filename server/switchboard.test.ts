import assert from "node:assert/strict";
import { test } from "node:test";
import {
  DEFAULT_PROVIDERS,
  parseImport,
  selectInjection,
  type ServerEntry,
  switchboardSettings,
} from "../shared/switchboard.ts";

const stdio = { type: "stdio", command: "npm", args: ["exec", "example"] } as const;
const examples = {
  script: { command: "npm", args: ["exec", "example"] },
  remote: { url: "https://example.test/mcp", headers: { Authorization: "fixture" } },
  stream: { type: "sse", url: "https://example.test/sse" },
};

test("imports wrapped and direct server maps, infers implicit types and keeps explicit SSE", () => {
  const expected = {
    servers: [
      { name: "script", enabled: true, config: stdio },
      { name: "remote", enabled: true, config: { ...examples.remote, type: "http" } },
      { name: "stream", enabled: true, config: examples.stream },
    ],
    issues: [],
  };
  assert.deepEqual(parseImport(JSON.stringify(examples)), expected);
  assert.deepEqual(parseImport(JSON.stringify({ mcpServers: examples })), expected);
  assert.deepEqual(parseImport('{"mcpServers":{"command":"example"}}').servers, [
    { name: "mcpServers", enabled: true, config: { type: "stdio", command: "example" } },
  ]);
});

test("import and settings validation preserve alwaysLoad for each transport", () => {
  const { servers, issues } = parseImport(JSON.stringify({
    script: { ...examples.script, alwaysLoad: true },
    remote: { ...examples.remote, alwaysLoad: false },
    stream: { ...examples.stream, alwaysLoad: true },
  }));
  assert.deepEqual(issues, []);
  assert.deepEqual(servers.map(({ config }) => config.alwaysLoad), [true, false, true]);
  assert.deepEqual(
    switchboardSettings.schema.parse({ servers }).servers.map(({ config }) => config.alwaysLoad),
    [true, false, true],
  );
});

test("settings and import reject __proto__ as a reserved server name", () => {
  assert.deepEqual(parseImport('{"mcpServers":{"__proto__":{"command":"example"}}}'), {
    servers: [],
    issues: [{ name: "__proto__", reason: "reservedName" }],
  });
  const result = switchboardSettings.schema.safeParse({ servers: [{ ...entry, name: "__proto__" }] });
  assert.equal(result.success, false);
  assert.equal(result.error?.issues[0].message, "reservedName");
});

test("reports each bad import entry without discarding valid entries", () => {
  assert.deepEqual(parseImport(JSON.stringify({
    mcpServers: {
      PaSeO: examples.script,
      "bad.name": examples.script,
      unrecognized: { type: "other", command: "npm" },
      malformed: { type: "http", url: "file:///tmp/mcp" },
      noHost: { url: "http:///mcp" },
      valid: examples.script,
    },
  })), {
    servers: [{ name: "valid", enabled: true, config: stdio }],
    issues: [
      { name: "PaSeO", reason: "reservedName" },
      { name: "bad.name", reason: "invalidName" },
      { name: "unrecognized", reason: "invalidConfig" },
      { name: "malformed", reason: "invalidConfig" },
      { name: "noHost", reason: "invalidConfig" },
    ],
  });
});

test("distinguishes invalid JSON from a JSON value that is not a server map", () => {
  assert.deepEqual(parseImport("{"), { servers: [], issues: [{ reason: "invalidJson" }] });
  for (const text of ["null", "[]", '{"mcpServers":null}']) {
    assert.deepEqual(parseImport(text), { servers: [], issues: [{ reason: "invalidMap" }] });
  }
});

const entry: ServerEntry = { name: "Example_1-a", enabled: true, config: { type: "stdio", command: "example" } };

test("provides host defaults and accepts a valid name", () => {
  assert.deepEqual(switchboardSettings.schema.parse({}), { providers: DEFAULT_PROVIDERS, servers: [] });
  assert.deepEqual(switchboardSettings.schema.parse({ servers: [entry] }).servers, [entry]);
});

test("settings reject empty, reserved, invalid and duplicate server names", () => {
  for (const name of ["", "paseo", "PaSeO", "with space", "with.dot", "带中文"]) {
    assert.equal(switchboardSettings.schema.safeParse({ servers: [{ ...entry, name }] }).success, false, name);
  }
  assert.equal(switchboardSettings.schema.safeParse({ servers: [entry, { ...entry, enabled: false }] }).success, false);
});

const request = { purpose: "interactive", provider: "codex", labels: {} } as const;
const settings = switchboardSettings.schema.parse({ servers: [entry, { ...entry, name: "disabled", enabled: false }] });

test("injects only enabled servers into a selected provider", () => {
  assert.deepEqual(selectInjection(request, settings), { [entry.name]: entry.config });
  assert.equal(selectInjection({ ...request, provider: "unknown" }, settings), undefined);
  assert.equal(selectInjection(request, { ...settings, providers: [] }), undefined);
});

test("skips history, Bots agents, an empty list and a wholly disabled list", () => {
  assert.equal(selectInjection({ ...request, purpose: "history" }, settings), undefined);
  assert.equal(selectInjection({ ...request, labels: { "paseo-bots.bot": "" } }, settings), undefined);
  assert.equal(selectInjection(request, { ...settings, servers: [] }), undefined);
  assert.equal(selectInjection(request, { ...settings, servers: [{ ...entry, enabled: false }] }), undefined);
});
