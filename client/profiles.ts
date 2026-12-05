import { COMPOSIO_SERVER_ID } from "../shared/session-mcp-contracts.ts";
import { isOAuthEntry, type Profile, type SwitchboardValues } from "../shared/switchboard.ts";

export const PROFILE_NAME_MAX = 40;
export const SERVER_SEARCH_THRESHOLD = 8;

export type ProfileNameError = "profileNameEmpty" | "profileNameTooLong" | "profileNameDuplicate";

let nextProfileId = 0;

export function createProfileId(existingIds: ReadonlySet<string>): string {
  const prefix = `prf-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  let id: string;
  do {
    id = `${prefix}-${nextProfileId++}`;
  } while (existingIds.has(id));
  return id;
}

export function validateProfileName(
  raw: string,
  profiles: readonly Profile[],
  ignoreId?: string,
): ProfileNameError | undefined {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return "profileNameEmpty";
  if (trimmed.length > PROFILE_NAME_MAX) return "profileNameTooLong";
  const normalized = trimmed.toLowerCase();
  const duplicate = profiles.some(
    (profile) => profile.id !== ignoreId && profile.name.trim().toLowerCase() === normalized,
  );
  if (duplicate) return "profileNameDuplicate";
  return undefined;
}

export function effectiveProfileDisabled(profile: Profile, toggleableIds: ReadonlySet<string>): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const id of profile.disabled) {
    if (toggleableIds.has(id) && !seen.has(id)) {
      seen.add(id);
      result.push(id);
    }
  }
  return result;
}

export function countMissingServers(profile: Profile, existingIds: ReadonlySet<string>): number {
  let missing = 0;
  for (const id of profile.disabled) {
    if (!existingIds.has(id)) missing++;
  }
  return missing;
}

export function sameIdSet(left: readonly string[], right: readonly string[]): boolean {
  const leftSet = new Set(left);
  const rightSet = new Set(right);
  if (leftSet.size !== rightSet.size) return false;
  for (const id of leftSet) {
    if (!rightSet.has(id)) return false;
  }
  return true;
}

export function findMatchedProfile(
  disabled: readonly string[],
  profiles: readonly Profile[],
  toggleableIds: ReadonlySet<string>,
  preferredId?: string | null,
): Profile | null {
  const clean = disabled.filter((id) => toggleableIds.has(id));
  if (preferredId) {
    const preferred = profiles.find((profile) => profile.id === preferredId);
    if (preferred && sameIdSet(effectiveProfileDisabled(preferred, toggleableIds), clean)) {
      return preferred;
    }
  }
  if (clean.length === 0) return null;
  return profiles.find((profile) => sameIdSet(effectiveProfileDisabled(profile, toggleableIds), clean)) ?? null;
}

export function profileSnapshot(profile: Profile): string {
  return JSON.stringify({ id: profile.id, name: profile.name, disabled: profile.disabled });
}

export function describeProfileTargets(profile: Profile, values: SwitchboardValues) {
  const nameById = new Map<string, string>();
  for (const server of values.servers) {
    nameById.set(server.id, server.name);
  }
  if (values.composio) {
    nameById.set(COMPOSIO_SERVER_ID, values.composio.name);
  }

  const existingNames: string[] = [];
  let missingCount = 0;
  for (const id of profile.disabled) {
    const name = nameById.get(id);
    if (name !== undefined) existingNames.push(name);
    else missingCount++;
  }
  return { existingNames, missingCount };
}

export type ProfileSwitchItem = {
  id: string;
  name: string;
  kind: "static" | "oauth" | "composio";
  enabled: boolean;
};

export function listProfileSwitchItems(values: SwitchboardValues): ProfileSwitchItem[] {
  const items: ProfileSwitchItem[] = values.servers.map((server) => ({
    id: server.id,
    name: server.name,
    kind: isOAuthEntry(server) ? "oauth" : "static",
    enabled: server.enabled,
  }));
  if (values.composio) {
    items.push({
      id: COMPOSIO_SERVER_ID,
      name: values.composio.name,
      kind: "composio",
      enabled: values.composio.enabled,
    });
  }
  return items;
}

export function filterServersByQuery<T extends { name: string }>(
  items: readonly T[],
  query: string,
): readonly T[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return items;
  return items.filter((item) => item.name.toLowerCase().includes(needle));
}

export function buildProfileDisabledForSettingsEdit(
  original: Profile,
  items: readonly ProfileSwitchItem[],
  editableDisabled: ReadonlySet<string>,
): string[] {
  const originalSet = new Set(original.disabled);
  const result: string[] = [];
  for (const item of items) {
    if (!item.enabled) {
      if (originalSet.has(item.id)) result.push(item.id);
    } else if (editableDisabled.has(item.id)) {
      result.push(item.id);
    }
  }
  return result;
}

export function buildProfileDisabledForDraftUpdate(
  original: Profile,
  existingServerIds: ReadonlySet<string>,
  toggleableIds: ReadonlySet<string>,
  currentDisabled: readonly string[],
): string[] {
  const preserved = original.disabled.filter(
    (id) => existingServerIds.has(id) && !toggleableIds.has(id),
  );
  const toggled = currentDisabled.filter((id) => toggleableIds.has(id));
  return Array.from(new Set([...preserved, ...toggled]));
}

export function countProfileBindings(
  profileId: string,
  values: Pick<SwitchboardValues, "agentConfigBindings" | "providerProfileDefaults">,
): number {
  let count = 0;
  for (const boundId of Object.values(values.agentConfigBindings ?? {})) {
    if (boundId === profileId) count++;
  }
  for (const boundId of Object.values(values.providerProfileDefaults ?? {})) {
    if (boundId === profileId) count++;
  }
  return count;
}

export function hasActiveAutoApplyBindings(
  values: Pick<SwitchboardValues, "profiles" | "agentConfigBindings" | "providerProfileDefaults">,
  provider?: string,
): boolean {
  const profileIds = new Set(values.profiles.map((profile) => profile.id));
  if (profileIds.size === 0) return false;
  for (const boundId of Object.values(values.agentConfigBindings ?? {})) {
    if (profileIds.has(boundId)) return true;
  }
  if (!provider) return false;
  const defaultId = values.providerProfileDefaults?.[provider];
  return defaultId !== undefined && profileIds.has(defaultId);
}

export function filterAgentConfigsByQuery<T extends { name: string; provider: string }>(
  items: readonly T[],
  query: string,
): readonly T[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return items;
  return items.filter(
    (item) => item.name.toLowerCase().includes(needle) || item.provider.toLowerCase().includes(needle),
  );
}
