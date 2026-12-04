import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import type { PluginSessionOpenRequest } from "@getpaseo/plugin/server";
import { oauthFinishRpc, oauthStartRpc } from "../../shared/oauth-contracts.ts";
import { switchboardSettings, type McpServerConfig } from "../../shared/switchboard.ts";
import { createOAuth } from "../oauth.ts";
import type { createCredentialStore } from "../store.ts";
import type { oauthFixture } from "./oauth.ts";
import { startPlugin } from "./plugin.ts";

export const baseRequest: PluginSessionOpenRequest = {
  agentId: "fixture-agent", workspaceId: null, provider: "codex", cwd: "/tmp", reason: "resume", purpose: "interactive",
  title: null, background: false, labels: {}, metadata: {}, tools: [], env: {}, mcpServers: {},
};
export const staticEntry = { id: "static", name: "static", enabled: true, config: { type: "stdio", command: "fixture-command" } } as const;
export const entries = (url: string) => [staticEntry, { id: "managed", name: "managed", enabled: true, auth: "oauth", config: {
  type: "http", url, alwaysLoad: true,
  headers: { "Authorization": "ignored-static-secret", Cookie: "ignored-cookie", "X-Configured": "configured" },
} }];

export function runtime(t: TestContext, home: string, url: string) {
  let values = switchboardSettings.schema.parse({ servers: entries(url) });
  let readFailure: "invalid" | "throw" | undefined;
  const { cleanup, hook, probe, rpc } = startPlugin(home, async () => {
    if (readFailure === "throw") throw new Error("fixture read error");
    return readFailure ? { status: readFailure } : { status: "ready", values, revision: "saved" };
  });
  t.after(cleanup);
  return {
    cleanup,
    setEntries(servers: unknown) { values = switchboardSettings.schema.parse({ servers }); },
    setReadFailure(failure?: typeof readFailure) { readFailure = failure; },
    hook, rpc,
    probe: () => probe("managed"),
  };
}

type Runtime = ReturnType<typeof runtime>;
type Fixture = Awaited<ReturnType<typeof oauthFixture>>;

export function callback(authorization: string, fixture: Fixture) {
  const auth = new URL(authorization);
  const address = new URL(auth.searchParams.get("redirect_uri")!);
  address.searchParams.set("state", auth.searchParams.get("state")!);
  address.searchParams.set("iss", fixture.issuer);
  address.searchParams.set("code", fixture.secrets.code);
  return address;
}

export async function login(app: Runtime, fixture: Fixture) {
  const prepared = await app.rpc(oauthStartRpc, { name: "managed" });
  const url = callback(prepared.url, fixture);
  assert.deepEqual(await app.rpc(oauthFinishRpc, { callbackUrl: url.href }), { ok: true });
  return prepared;
}

export async function managedConfig(app: Runtime, name = "managed") {
  const reply = await app.hook({ request: baseRequest });
  const config = reply?.mcpServers[name];
  assert.ok(config?.type === "http");
  return config;
}

export function useMcp(config: Extract<McpServerConfig, { type: "http" }>) {
  return fetch(config.url, {
    method: "POST", headers: {
      ...config.headers, "Content-Type": "application/json", "Mcp-Protocol-Version": "2025-11-25",
      Cookie: "client-cookie", "X-Client-Private": "client-only",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
  });
}

export function localOAuth(t: TestContext, fixture: Fixture, store: ReturnType<typeof createCredentialStore>) {
  const auth = createOAuth(store, async () => switchboardSettings.schema.parse({ servers: entries(fixture.resource) }),
    async () => "http://127.0.0.1:43101");
  t.after(() => auth.stop());
  return auth;
}
