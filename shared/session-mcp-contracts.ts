import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { switchboardEntryId } from "./switchboard.ts";

export { COMPOSIO_SERVER_ID } from "./switchboard.ts";

export const SESSION_DISABLED_KEY = "mcpSwitchboardDisabled";
export const SESSION_TAG_KEY = "mcpSwitchboardTag";

export function parseSessionDisabled(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter((id): id is string => typeof id === "string" && switchboardEntryId.safeParse(id).success))];
}

export const sessionMcpSkipReason = z.enum([
  "providerDisabled", "entryDisabled", "sessionDisabled", "oauthUnavailable", "gatewayUnavailable", "composioUnavailable",
]);
const sessionMcpEntry = z.object({
  id: z.string(),
  name: z.string(),
  kind: z.enum(["static", "oauth", "composio"]),
  status: z.enum(["injected", "skipped"]),
  reason: sessionMcpSkipReason.optional(),
});
const sessionMcpPreview = z.object({
  provider: z.string(),
  entries: z.array(sessionMcpEntry),
  reason: z.enum(["providerDisabled", "settingsUnavailable", "botSession"]).optional(),
});
const sessionProfileSource = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("agentConfig"), agentConfigName: z.string(), profileName: z.string() }),
  z.object({ kind: z.literal("providerDefault"), profileName: z.string() }),
]);
const sessionMcpRecord = sessionMcpPreview.extend({
  openedAt: z.number().int().nonnegative(),
  openReason: z.enum(["create", "resume", "refresh", "import"]),
  profileSource: sessionProfileSource.optional(),
});
const sessionNativeMcp = z.object({
  entries: z.array(z.object({ name: z.string(), sources: z.array(z.string()), conflict: z.boolean() })),
  unreadable: z.array(z.string()),
});

export const sessionMcpRpc = defineRpc({
  name: "switchboard.session.mcp",
  input: z.object({
    agentId: z.string().min(1).max(256).optional(),
    provider: z.string().min(1).max(128).optional(),
    cwd: z.string().min(1).max(4096).optional(),
    disabled: z.array(switchboardEntryId).optional(),
  }),
  output: z.object({
    record: sessionMcpRecord.nullable(),
    preview: sessionMcpPreview.nullable(),
    native: sessionNativeMcp,
    changedSinceOpen: z.boolean(),
  }),
});

export type SessionMcpSkipReason = z.infer<typeof sessionMcpSkipReason>;
export type SessionMcpEntry = z.infer<typeof sessionMcpEntry>;
export type SessionMcpPreview = z.infer<typeof sessionMcpPreview>;
export type SessionMcpRecord = z.infer<typeof sessionMcpRecord>;
export type SessionNativeMcp = z.infer<typeof sessionNativeMcp>;
export type SessionProfileSource = z.infer<typeof sessionProfileSource>;
