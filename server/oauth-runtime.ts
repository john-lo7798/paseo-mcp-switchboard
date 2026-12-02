import type { PluginServerContext, PluginSettings } from "@getpaseo/plugin/server";
import {
  credentialsClearRpc, oauthDisconnectRpc, oauthFinishRpc, oauthResourceKey, oauthStartRpc, oauthStatusRpc,
} from "../shared/oauth-contracts.ts";
import type { switchboardSettings } from "../shared/switchboard.ts";
import { createGateway } from "./gateway.ts";
import { createOAuth } from "./oauth.ts";
import { createCredentialStore } from "./store.ts";

export async function within<T>(work: Promise<T>, milliseconds: number): Promise<T> {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work, new Promise<never>((_resolve, reject) => {
        timeout = setTimeout(() => reject(new Error("oauthTimeout")), milliseconds);
      }),
    ]);
  } finally {
    clearTimeout(timeout);
  }
}

async function fixedErrors<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch {
    throw new Error("oauthUnavailable");
  }
}

export function registerOAuth(server: PluginServerContext, settings: PluginSettings<typeof switchboardSettings.schema>) {
  const store = createCredentialStore();
  const readSettings = async () => {
    const saved = await settings.read();
    return saved.status === "ready" ? saved.values : undefined;
  };
  const auth = createOAuth(store, readSettings, (): Promise<string> => gateway.ensureListening(),
    (resource) => gateway.abortRequests(resource));
  const gateway = createGateway(store, auth, readSettings);

  server.handle(oauthStartRpc, ({ name }) => fixedErrors(() => within(auth.start(name), 25_000)));
  server.handle(oauthFinishRpc, async ({ callbackUrl }) => {
    try {
      return await within(auth.finish(callbackUrl), 25_000);
    } catch {
      return { ok: false as const, detail: "exchangeFailed" as const };
    }
  });
  server.handle(oauthStatusRpc, () => fixedErrors(() => auth.status()));
  server.handle(oauthDisconnectRpc, ({ url }) => fixedErrors(async () => {
    await auth.disconnect(oauthResourceKey(url));
    return { ok: true as const };
  }));
  server.handle(credentialsClearRpc, () => fixedErrors(async () => {
    await auth.clear(gateway.port);
    return { cleared: true as const };
  }));

  // On plugin reload, restore existing launch URLs before the hook runs.
  void store.ready.then(() => {
    if (Object.keys(store.data?.oauth ?? {}).length) return gateway.ensureListening();
  }).catch(() => {});

  return {
    gateway,
    async close() {
      try {
        await auth.stop();
      } finally {
        gateway.close();
      }
    },
  };
}
