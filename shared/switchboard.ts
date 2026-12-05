import { defineRpc, defineSettings } from "@getpaseo/plugin";
import { z } from "zod";
import { isOAuthEndpoint, oauthResourceKey } from "./oauth-contracts.ts";

export const DEFAULT_PROVIDERS = ["claude", "codex", "antigravity", "better-paseo-antigravity"] as const;

const providerId = z.string().trim().min(1);
const stringMap = z.record(z.string(), z.string());
const remoteFields = {
  // React Native's URL parser accepts some strings with no host.
  url: z.url().regex(/^https?:\/\/[^/?#\s\\]+(?:[/?#]\S*)?$/i),
  headers: stringMap.optional(),
  alwaysLoad: z.boolean().optional(),
};

export const McpServerConfig = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("stdio"),
    command: z.string().refine((value) => value.trim().length > 0),
    args: z.array(z.string()).optional(),
    env: stringMap.optional(),
    alwaysLoad: z.boolean().optional(),
  }),
  z.object({ type: z.literal("http"), ...remoteFields }),
  z.object({ type: z.literal("sse"), ...remoteFields }),
]);
export type McpServerConfig = z.infer<typeof McpServerConfig>;

export function isReservedServerName(name: string): boolean {
  return name.toLowerCase() === "paseo" || name === "__proto__";
}

export const serverName = z.string()
  .regex(/^[A-Za-z0-9_-]+$/, "invalidName")
  .refine((name) => !isReservedServerName(name), "reservedName");

export const serverId = z.string().regex(/^[A-Za-z0-9_-]+$/);
export const COMPOSIO_SERVER_ID = ":composio";
export const switchboardEntryId = z.union([serverId, z.literal(COMPOSIO_SERVER_ID)]);

const serverEntry = z.object({
  id: serverId,
  name: serverName,
  enabled: z.boolean(),
  config: McpServerConfig,
  auth: z.literal("oauth").optional(),
});
export type ServerEntry = z.infer<typeof serverEntry>;
export type ServerDraft = Omit<ServerEntry, "id">;
export type OAuthEntry = ServerEntry & { auth: "oauth"; config: Extract<McpServerConfig, { type: "http" }> };

export function isOAuthEntry(entry: ServerEntry): entry is OAuthEntry {
  return entry.auth === "oauth" && entry.config.type === "http";
}

export const DEFAULT_COMPOSIO_NAME = "composio";
const composioSettings = z.object({ name: serverName, enabled: z.boolean() });
export type ComposioSettings = z.infer<typeof composioSettings>;

const profile = z.object({
  id: serverId,
  name: z.string().trim().min(1).max(40),
  disabled: z.array(switchboardEntryId),
});
export type Profile = z.infer<typeof profile>;

export const switchboardSettings = defineSettings({
  id: "switchboard",
  scope: "host",
  version: 2,
  migrate(values, fromVersion) {
    if (fromVersion !== 1 || !isRecord(values) || !Array.isArray(values.servers)) return values;
    return {
      ...values,
      servers: values.servers.map((entry: unknown) => isRecord(entry) && typeof entry.name === "string" && !Object.hasOwn(entry, "id")
        ? { ...entry, id: entry.name }
        : entry),
    };
  },
  schema: z.object({
    servers: z.array(serverEntry.superRefine((entry, ctx) => {
      if (entry.auth && (!isOAuthEntry(entry) || !isOAuthEndpoint(entry.config.url))) {
        ctx.addIssue({ code: "custom", path: ["auth"], message: "oauthHttpsRequired" });
      }
    }).transform((entry) => isOAuthEntry(entry)
      ? { ...entry, config: { ...entry.config, url: oauthResourceKey(entry.config.url) } }
      : entry)).default([]),
    providers: z.array(providerId).default(() => [...DEFAULT_PROVIDERS]),
    composio: composioSettings.optional(),
    profiles: z.array(profile).superRefine((profiles, ctx) => {
      const ids = new Set<string>();
      const names = new Set<string>();
      profiles.forEach(({ id, name }, index) => {
        const normalized = name.toLowerCase();
        if (ids.has(id)) ctx.addIssue({ code: "custom", path: [index, "id"], message: "duplicateId" });
        if (names.has(normalized)) ctx.addIssue({ code: "custom", path: [index, "name"], message: "duplicateName" });
        ids.add(id);
        names.add(normalized);
      });
    }).default([]),
    agentConfigBindings: z.record(z.string().min(1), serverId).default({}),
    providerProfileDefaults: z.record(providerId, serverId).default({}),
  }).superRefine(({ servers, composio }, ctx) => {
    const ids = new Set<string>();
    const names = new Set<string>();
    servers.forEach(({ id, name }, index) => {
      if (ids.has(id)) {
        ctx.addIssue({ code: "custom", path: ["servers", index, "id"], message: "duplicateId" });
      }
      ids.add(id);
      if (names.has(name)) {
        ctx.addIssue({ code: "custom", path: ["servers", index, "name"], message: "duplicateName" });
      }
      names.add(name);
    });
    if (composio && names.has(composio.name)) {
      ctx.addIssue({ code: "custom", path: ["composio", "name"], message: "duplicateName" });
    }
  }).transform((values) => {
    const profileIds = new Set(values.profiles.map(({ id }) => id));
    return {
      ...values,
      agentConfigBindings: Object.fromEntries(Object.entries(values.agentConfigBindings).filter(([, id]) => profileIds.has(id))),
      providerProfileDefaults: Object.fromEntries(Object.entries(values.providerProfileDefaults).filter(([, id]) => profileIds.has(id))),
    };
  }),
});
export type SwitchboardValues = z.infer<typeof switchboardSettings.schema>;

const nativeConflict = z.object({ name: z.string(), sources: z.array(z.string()) });
const nativeConflictReport = z.object({
  conflicts: z.array(nativeConflict),
  unreadable: z.array(z.string()),
});
export type NativeConflictReport = z.infer<typeof nativeConflictReport>;

export const nativeConflictsRpc = defineRpc({
  name: "switchboard.native-conflicts",
  input: z.object({ names: z.array(serverName) }),
  output: nativeConflictReport,
});

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

type ImportIssue =
  | { reason: "invalidJson" | "invalidMap" }
  | { name: string; reason: "invalidName" | "reservedName" | "invalidConfig" | "duplicateImportName" };

export type ImportResult = { servers: ServerDraft[]; issues: ImportIssue[] };

function parseConfig(raw: unknown) {
  const config = isRecord(raw) && raw.type === undefined
    ? { ...raw, type: typeof raw.command === "string" ? "stdio" : typeof raw.url === "string" ? "http" : undefined }
    : raw;
  return McpServerConfig.safeParse(config);
}

function duplicateImportNames(text: string, wrapped: boolean): Set<string> {
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  let depth = 0;
  let inWrappedMap = false;
  let seenWrapper = false;

  // JSON.parse has validated the text. Scan strings and delimiters to recover
  // keys that it overwrote, without inspecting keys inside server configs.
  for (const [token, quoted, colon] of text.matchAll(/("(?:[^"\\]|\\.)*")(\s*:)?|[{}\[\]]/g)) {
    if (token === "{" || token === "[") depth++;
    else if (token === "}" || token === "]") depth--;
    else if (colon && wrapped && depth === 1) {
      inWrappedMap = JSON.parse(quoted) === "mcpServers";
      if (inWrappedMap) {
        if (seenWrapper) duplicates.add("mcpServers");
        seenWrapper = true;
        seen.clear();
      }
    } else if (colon && (wrapped ? depth === 2 && inWrappedMap : depth === 1)) {
      const name: string = JSON.parse(quoted);
      if (seen.has(name)) duplicates.add(name);
      seen.add(name);
    }
  }
  return duplicates;
}

export function parseImport(text: string): ImportResult {
  let root: unknown;
  try {
    root = JSON.parse(text);
  } catch {
    return { servers: [], issues: [{ reason: "invalidJson" }] };
  }

  if (!isRecord(root)) return { servers: [], issues: [{ reason: "invalidMap" }] };
  // A direct map can also have a server whose name is "mcpServers".
  const wrapped = Object.hasOwn(root, "mcpServers") && !parseConfig(root.mcpServers).success;
  const duplicates = duplicateImportNames(text, wrapped);
  if (duplicates.size) {
    return { servers: [], issues: Array.from(duplicates, (name) => ({ name, reason: "duplicateImportName" })) };
  }
  const entries = wrapped ? root.mcpServers : root;
  if (!isRecord(entries)) return { servers: [], issues: [{ reason: "invalidMap" }] };

  const servers: ServerDraft[] = [];
  const issues: ImportIssue[] = [];
  for (const [name, raw] of Object.entries(entries)) {
    if (!serverName.safeParse(name).success) {
      issues.push({ name, reason: isReservedServerName(name) ? "reservedName" : "invalidName" });
      continue;
    }
    const parsed = parseConfig(raw);
    if (parsed.success) servers.push({ name, enabled: true, config: parsed.data });
    else issues.push({ name, reason: "invalidConfig" });
  }
  return { servers, issues };
}

type InjectionRequest = {
  purpose: "interactive" | "history";
  labels: Readonly<Record<string, string>>;
  provider: string;
};

export function isBotSession(labels: InjectionRequest["labels"]): boolean {
  return Object.hasOwn(labels, "paseo-bots.bot");
}

export function shouldSkipInjection(request: InjectionRequest): boolean {
  return request.purpose === "history" || isBotSession(request.labels);
}

export function selectInjection(
  request: InjectionRequest,
  settings: SwitchboardValues,
  resolveManaged?: (entry: OAuthEntry) => McpServerConfig | undefined,
) {
  if (shouldSkipInjection(request) || !settings.providers.includes(request.provider)) return undefined;

  const enabled = settings.servers.flatMap((entry): [string, McpServerConfig][] => {
    if (!entry.enabled) return [];
    const config = isOAuthEntry(entry) ? resolveManaged?.(entry) : entry.config;
    return config ? [[entry.name, config]] : [];
  });
  return enabled.length ? Object.fromEntries(enabled) : undefined;
}
