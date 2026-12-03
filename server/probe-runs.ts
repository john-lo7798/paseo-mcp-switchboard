import type { PluginServerContext, PluginSettings } from "@getpaseo/plugin/server";
import { randomUUID } from "node:crypto";
import { prepareTestRpc, testSubscription, type ProbeResult, type ProbeTarget } from "../shared/connection-contracts.ts";
import { isOAuthEntry, type McpServerConfig, type OAuthEntry, type switchboardSettings } from "../shared/switchboard.ts";
import { nodeAbortSignal } from "./abort-signal.ts";
import { probeConnection } from "./probe.ts";

const TICKET_TTL = 2 * 60_000;

export function registerProbes(
  server: PluginServerContext,
  settings: PluginSettings<typeof switchboardSettings.schema>,
  resolveManaged: (entry?: OAuthEntry) => Promise<McpServerConfig | undefined>,
) {
  const tickets = new Map<string, ProbeTarget & { expiresAt: number }>();
  const active = new Map<AbortController, Promise<ProbeResult>>();
  let stopping = false;

  server.handle(prepareTestRpc, (target) => {
    if (stopping) throw new Error("probeInterrupted");
    const now = performance.now();
    for (const [ticket, prepared] of tickets) {
      if (prepared.expiresAt <= now) tickets.delete(ticket);
    }
    const ticket = randomUUID();
    tickets.set(ticket, { ...target, expiresAt: now + TICKET_TTL });
    return { ticket };
  });

  server.handle(testSubscription, async ({ ticket }, { push, signal }) => {
    if (stopping || signal.aborted) return;
    const fail = (message: NonNullable<ProbeResult["message"]>) => push({ ok: false, ms: 0, stage: "config", message });
    const prepared = tickets.get(ticket);
    tickets.delete(ticket);
    if (!prepared || prepared.expiresAt <= performance.now()) return fail("probeInterrupted");
    const { name, revision } = prepared;

    let saved: Awaited<ReturnType<typeof settings.read>> | undefined;
    try {
      saved = await settings.read();
    } catch {
      // Return the fixed configuration failure below.
    }
    if (stopping || signal.aborted) return;
    if (saved?.status !== "ready") return fail("probeUnavailable");
    if (saved.revision !== revision) return fail("probeRevisionChanged");
    const entry = saved.values.servers.find((candidate) => candidate.name === name);
    const composio = saved.values.composio?.name === name ? saved.values.composio : undefined;
    if (!entry && !composio) return fail("probeMissing");
    const oauth = entry && isOAuthEntry(entry) ? entry : undefined;
    if (oauth && !oauth.enabled) return fail("probeOAuthDisabled");
    if (composio && !composio.enabled) return fail("probeComposioDisabled");
    let config: McpServerConfig | undefined;
    try {
      config = oauth || composio ? await resolveManaged(oauth) : entry?.config;
    } catch {
      if (!stopping && !signal.aborted) await fail("probeUnavailable");
      return;
    }
    if (stopping || signal.aborted) return;
    if (!config) return push({ ok: false, ms: 0, stage: "auth",
      message: composio ? "probeComposioLogin" : "probeOAuthLogin", needsLogin: true });
    const run = new AbortController();
    const result = probeConnection(config, nodeAbortSignal.any([signal, run.signal]), undefined, composio ? "composio" : Boolean(oauth));
    active.set(run, result);
    try {
      const outcome = await result.catch((): ProbeResult => ({
        ok: false, ms: 0, stage: "connect", message: "probeConnectFailed",
      }));
      if (!stopping && !signal.aborted) await push(outcome);
    } finally {
      active.delete(run);
    }
  });

  return async () => {
    stopping = true;
    tickets.clear();
    for (const run of active.keys()) run.abort();
    await Promise.allSettled(active.values());
  };
}
