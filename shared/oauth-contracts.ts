import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

export function isOAuthEndpoint(value: string, allowLoopback = true): boolean {
  try {
    const url = new URL(value);
    return !url.username && !url.password && !value.includes("#")
      && (url.protocol === "https:" || (allowLoopback && url.protocol === "http:"
        && (url.hostname === "127.0.0.1" || url.hostname === "localhost")));
  } catch {
    return false;
  }
}

export function oauthResourceKey(value: string): string {
  const query = value.indexOf("?");
  const path = query < 0 ? value : value.slice(0, query);
  return path.replace(/\/+$/, "") + (query < 0 ? "" : value.slice(query));
}

const pending = z.object({ url: z.string(), authorizationOrigin: z.string(), expiresAt: z.number() });
export const oauthStatusRpc = defineRpc({
  name: "switchboard.oauth.status",
  input: z.object({}),
  output: z.object({
    entries: z.array(z.object({
      name: z.string(), url: z.string(), issuer: z.string().optional(),
      state: z.enum(["signedOut", "pending", "connected", "needsRelogin", "error"]),
      pending: pending.optional(), expiresAt: z.number().optional(), crossDomain: z.boolean().optional(),
    })),
    orphans: z.array(z.object({ url: z.string(), issuer: z.string() })),
    store: z.enum(["ok", "corrupt"]),
    settings: z.enum(["ready", "unavailable"]),
  }),
});
export type OAuthStatus = z.output<typeof oauthStatusRpc.output>;

export const oauthStartRpc = defineRpc({
  name: "switchboard.oauth.start",
  input: z.object({ name: z.string() }),
  output: pending.extend({ issuer: z.string() }),
});
export const oauthFinishRpc = defineRpc({
  name: "switchboard.oauth.finish",
  input: z.object({ callbackUrl: z.string().max(16 * 1024) }),
  output: z.discriminatedUnion("ok", [
    z.object({ ok: z.literal(true) }),
    z.object({ ok: z.literal(false), detail: z.enum(["expired", "stateMismatch", "issMismatch", "exchangeFailed"]) }),
  ]),
});
export type OAuthFinish = z.output<typeof oauthFinishRpc.output>;

export const oauthDisconnectRpc = defineRpc({
  name: "switchboard.oauth.disconnect",
  input: z.object({ url: z.string() }),
  output: z.object({ ok: z.literal(true) }),
});
export const credentialsClearRpc = defineRpc({
  name: "switchboard.credentials.clear",
  input: z.object({}),
  output: z.object({ cleared: z.literal(true) }),
});
