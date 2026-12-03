import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

const login = z.object({ code: z.string(), url: z.string(), expiresAt: z.number() });
const ok = z.object({ ok: z.literal(true) });
export const itemSlug = z.string().regex(/^[a-z0-9_-]{1,128}$/);
export const COMPOSIO_ICON_MAX_PNG_BYTES = 64 * 1024;
export const accountId = z.string().regex(/^[A-Za-z0-9_-]{1,200}$/);
const alias = z.string().trim().max(120);
export const composioStatusRpc = defineRpc({
  name: "switchboard.composio.status", input: z.object({}),
  output: z.object({
    state: z.enum(["signedOut", "pending", "connected", "invalid"]),
    login: login.optional(), mode: z.enum(["user", "project"]).optional(),
    account: z.object({ email: z.string(), org: z.string() }).partial().optional(),
  }),
});
export const composioStartRpc = defineRpc({
  name: "switchboard.composio.login.start", input: z.object({}), output: login,
});
export const composioKeyRpc = defineRpc({
  name: "switchboard.composio.login.key", input: z.object({ apiKey: z.string().max(512) }), output: ok,
});
export const composioLogoutRpc = defineRpc({
  name: "switchboard.composio.logout", input: z.object({}),
  output: ok.extend({ revocationRequested: z.boolean() }),
});

const toolkit = z.object({
  slug: itemSlug, name: z.string(), description: z.string().optional(),
});
const tool = z.object({ slug: z.string(), name: z.string(), description: z.string().optional() });
const account = z.object({
  id: accountId, slug: itemSlug, state: z.enum(["connected", "pending", "failed"]),
  alias: z.string().optional(), name: z.string().optional(),
});
const connectedApp = toolkit.pick({ slug: true, name: true }).extend({ accounts: z.int().positive() });
export const composioToolkitsRpc = defineRpc({
  name: "switchboard.composio.toolkits",
  input: z.object({ search: z.string().trim().max(160), cursor: z.string().max(1024).optional() }),
  output: z.object({ items: z.array(toolkit), cursor: z.string().optional() }),
});
export const composioIconRpc = defineRpc({
  name: "switchboard.composio.icon", input: z.object({ slug: itemSlug }),
  output: z.object({ png: z.base64().min(1).max(4 * Math.ceil(COMPOSIO_ICON_MAX_PNG_BYTES / 3)).optional() }),
});
export const composioToolsRpc = defineRpc({
  name: "switchboard.composio.tools", input: z.object({ slug: itemSlug }),
  output: z.object({ tools: z.array(tool), hasMore: z.boolean() }),
});
export const composioAccountsRpc = defineRpc({
  name: "switchboard.composio.accounts", input: z.object({ slug: itemSlug }),
  output: z.object({ accounts: z.array(account), incomplete: z.boolean() }),
});
export const composioConnectedAppsRpc = defineRpc({
  name: "switchboard.composio.connected-apps", input: z.object({}),
  output: z.object({ items: z.array(connectedApp), incomplete: z.boolean() }),
});
export const composioConnectRpc = defineRpc({
  name: "switchboard.composio.accounts.connect", input: z.object({ slug: itemSlug, alias: alias.optional() }),
  output: z.object({ url: z.string(), accountId: accountId.optional() }),
});
export const composioRemoveRpc = defineRpc({
  name: "switchboard.composio.accounts.remove", input: z.object({ accountId, slug: itemSlug }), output: ok,
});
export const composioRenameRpc = defineRpc({
  name: "switchboard.composio.accounts.rename", input: z.object({ accountId, slug: itemSlug, alias }), output: ok,
});

export type ComposioStatus = z.output<typeof composioStatusRpc.output>;
export type ComposioToolkit = z.output<typeof toolkit>;
export type ComposioAccount = z.output<typeof account>;
export type ComposioConnectedApp = z.output<typeof connectedApp>;
