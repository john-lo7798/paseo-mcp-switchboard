import { defineRpc, defineSubscription, type SubscriptionEvent, type SubscriptionInput } from "@getpaseo/plugin";
import { z } from "zod";
import { serverId } from "./switchboard.ts";

const probeTarget = z.object({ name: z.string(), revision: z.string() });
const probeTicket = z.object({ ticket: z.string().uuid() });
export const prepareTestRpc = defineRpc({
  name: "switchboard.test.prepare",
  input: probeTarget,
  output: probeTicket,
});
export type ProbeTarget = z.infer<typeof probeTarget>;

export const testSubscription = defineSubscription({
  name: "switchboard.test",
  input: probeTicket,
  event: z.object({
    ok: z.boolean(),
    ms: z.number(),
    server: z.object({ name: z.string(), version: z.string() }).partial().optional(),
    protocolVersion: z.string().optional(),
    toolCount: z.number().optional(),
    hasMore: z.boolean().optional(),
    toolNames: z.array(z.string()).max(50).optional(),
    stage: z.enum(["config", "spawn", "connect", "auth", "initialize", "list", "timeout", "unsupported"]).optional(),
    message: z.enum([
      "probeUnavailable", "probeRevisionChanged", "probeMissing", "probeInterrupted", "probeSseUnsupported",
      "probeSpawnFailed", "probeConnectFailed", "probeRedirect", "probeAuthRequired", "probeUnauthorized",
      "probeForbidden", "probeHttpError",
      "probeInitializeFailed", "probeProtocolUnsupported", "probeListFailed", "probeTimedOut",
      "probeOAuthLogin", "probeOAuthDisabled", "probeComposioLogin", "probeComposioDisabled",
    ]).optional(),
    needsLogin: z.boolean().optional(),
    status: z.number().optional(),
    stderrTail: z.string().optional(),
  }),
});
export type ProbeInput = SubscriptionInput<typeof testSubscription>;
export type ProbeResult = SubscriptionEvent<typeof testSubscription>;

export const exportFormat = z.enum(["claude", "codex", "antigravity"]);
export const exportRpc = defineRpc({
  name: "switchboard.export",
  input: z.object({ format: exportFormat, serverIds: z.array(serverId).min(1) }),
  output: z.object({
    text: z.string(),
    containsSecrets: z.boolean(),
    skipped: z.array(z.object({ name: z.string(), reason: z.enum(["exportCodexSse", "exportAntigravitySse", "exportComposio"]) })),
    notes: z.array(z.object({ name: z.string(), note: z.enum(["exportOAuthClaude", "exportOAuthCodex", "exportOAuthAntigravity"]) })),
  }),
});
export type ExportFormat = z.infer<typeof exportFormat>;
export type ExportResult = z.output<typeof exportRpc.output>;
