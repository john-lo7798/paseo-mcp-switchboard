import { createComposioCatalog } from "./composio-catalog.ts";
import { createComposioSession } from "./composio-session.ts";
import type { CredentialStore } from "./store.ts";

export { logComposioFailure } from "./composio-api.ts";

export function createComposio(store: CredentialStore, abortRequests: () => void) {
  const toolkitNames = new Map<string, string>();
  const { manager, catalogSession } = createComposioSession(store, abortRequests, () => toolkitNames.clear());
  const { headers, stop, ...session } = manager;
  return { ...session, ...createComposioCatalog(catalogSession, toolkitNames), headers, stop };
}

export type ComposioManager = ReturnType<typeof createComposio>;
