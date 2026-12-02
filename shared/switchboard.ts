import { defineRpc, defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

export const DEFAULT_PROVIDERS = ["claude", "codex", "antigravity", "better-paseo-antigravity"];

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

const serverEntry = z.object({
  name: serverName,
  enabled: z.boolean(),
  config: McpServerConfig,
});
export type ServerEntry = z.infer<typeof serverEntry>;

export const switchboardSettings = defineSettings({
  id: "switchboard",
  scope: "host",
  version: 1,
  schema: z.object({
    servers: z.array(serverEntry).default([]),
    providers: z.array(z.string().trim().min(1)).default(DEFAULT_PROVIDERS),
  }).superRefine(({ servers }, ctx) => {
    const names = new Set<string>();
    servers.forEach(({ name }, index) => {
      if (names.has(name)) {
        ctx.addIssue({ code: "custom", path: ["servers", index, "name"], message: "duplicateName" });
      }
      names.add(name);
    });
  }),
});
export type SwitchboardValues = z.infer<typeof switchboardSettings.schema>;

const nativeConflict = z.object({ name: z.string(), sources: z.array(z.string()) });
export type NativeConflict = z.infer<typeof nativeConflict>;

export const nativeConflictsRpc = defineRpc({
  name: "switchboard.native-conflicts",
  input: z.object({ names: z.array(serverName) }),
  output: z.array(nativeConflict),
});

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

type ImportIssue =
  | { reason: "invalidJson" | "invalidMap" }
  | { name: string; reason: "invalidName" | "reservedName" | "invalidConfig" };

export type ImportResult = { servers: ServerEntry[]; issues: ImportIssue[] };

export function parseImport(text: string): ImportResult {
  let root: unknown;
  try {
    root = JSON.parse(text);
  } catch {
    return { servers: [], issues: [{ reason: "invalidJson" }] };
  }

  if (!isRecord(root)) return { servers: [], issues: [{ reason: "invalidMap" }] };
  const wrapped = root.mcpServers;
  // A direct map can also have a server whose name is "mcpServers".
  const looksLikeConfig = isRecord(wrapped)
    && [wrapped.type, wrapped.command, wrapped.url].some((value) => typeof value === "string");
  const entries = Object.hasOwn(root, "mcpServers") && !looksLikeConfig ? wrapped : root;
  if (!isRecord(entries)) return { servers: [], issues: [{ reason: "invalidMap" }] };

  const servers: ServerEntry[] = [];
  const issues: ImportIssue[] = [];
  for (const [name, raw] of Object.entries(entries)) {
    if (!serverName.safeParse(name).success) {
      issues.push({ name, reason: isReservedServerName(name) ? "reservedName" : "invalidName" });
      continue;
    }
    const config = isRecord(raw) && raw.type === undefined
      ? { ...raw, type: typeof raw.command === "string" ? "stdio" : typeof raw.url === "string" ? "http" : undefined }
      : raw;
    const parsed = McpServerConfig.safeParse(config);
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

export function shouldSkipInjection(request: InjectionRequest): boolean {
  return request.purpose === "history" || Object.hasOwn(request.labels, "paseo-bots.bot");
}

export function selectInjection(request: InjectionRequest, settings: SwitchboardValues) {
  if (shouldSkipInjection(request) || !settings.providers.includes(request.provider)) return undefined;

  const enabled = settings.servers.filter((entry) => entry.enabled);
  return enabled.length ? Object.fromEntries(enabled.map(({ name, config }) => [name, config])) : undefined;
}
