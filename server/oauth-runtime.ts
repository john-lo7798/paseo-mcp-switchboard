import type { PluginServerContext, PluginSettings } from "@getpaseo/plugin/server";
import {
  credentialsClearRpc, oauthDisconnectRpc, oauthFinishRpc, oauthResourceKey, oauthStartRpc, oauthStatusRpc,
} from "../shared/oauth-contracts.ts";
import type { OAuthEntry, switchboardSettings } from "../shared/switchboard.ts";
import {
  composioAccountsRpc, composioConnectedAppsRpc, composioConnectRpc, composioIconRpc, composioKeyRpc, composioLogoutRpc,
  composioRemoveRpc, composioRenameRpc, composioStartRpc, composioStatusRpc, composioToolkitsRpc, composioToolsRpc,
} from "../shared/composio-contracts.ts";
import { createComposioIcons } from "./composio-icons.ts";
import { createComposio, logComposioFailure } from "./composio.ts";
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

async function composioRpc<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await within(work(), 27_000);
  } catch (error) {
    logComposioFailure(error);
    throw new Error("composioUnavailable");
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
  const composio = createComposio(store, () => gateway.abortRequests("composio"));
  const toolkitIcon = createComposioIcons();
  const gateway = createGateway(store, auth, readSettings, composio);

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
    await composio.logout((remote) => auth.clear(gateway.port, remote));
    return { cleared: true as const };
  }));

  server.handle(composioStatusRpc, () => composioRpc(composio.status));
  server.handle(composioStartRpc, () => composioRpc(composio.start));
  server.handle(composioKeyRpc, ({ apiKey }) => composioRpc(async () => {
    await composio.pasteKey(apiKey);
    return { ok: true as const };
  }));
  server.handle(composioLogoutRpc, () => composioRpc(() => composio.logout()));
  server.handle(composioToolkitsRpc, ({ search, cursor }) => composioRpc(() => composio.toolkits(search, cursor)));
  server.handle(composioIconRpc, async ({ slug }) => {
    const png = await toolkitIcon(slug);
    return png === undefined ? {} : { png };
  });
  server.handle(composioToolsRpc, ({ slug }) => composioRpc(() => composio.tools(slug)));
  server.handle(composioAccountsRpc, ({ slug }) => composioRpc(() => composio.accounts(slug)));
  server.handle(composioConnectedAppsRpc, () => composioRpc(composio.connectedApps));
  server.handle(composioConnectRpc, ({ slug, alias }) => composioRpc(() => composio.connect(slug, alias)));
  server.handle(composioRemoveRpc, ({ slug, accountId }) => composioRpc(async () => {
    await composio.remove(slug, accountId);
    return { ok: true as const };
  }));
  server.handle(composioRenameRpc, ({ slug, accountId, alias }) => composioRpc(async () => {
    await composio.rename(slug, accountId, alias);
    return { ok: true as const };
  }));

  // On plugin reload, restore existing launch URLs before the hook runs.
  void store.ready.then(() => {
    if (store.data?.composio || Object.keys(store.data?.oauth ?? {}).length) return gateway.ensureListening();
  }).catch(() => {});

  return {
    gateway,
    async localAvailability() {
      await store.ready;
      return {
        oauth: (entry: OAuthEntry) => auth.canRoute(oauthResourceKey(entry.config.url)),
        composio: composio.canRoute,
      };
    },
    async close() {
      try {
        await Promise.all([auth.stop(), composio.stop()]);
      } finally {
        gateway.close();
      }
    },
  };
}
