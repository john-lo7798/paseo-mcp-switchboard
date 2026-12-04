import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { parse as parseToml } from "smol-toml";
import type { SessionNativeMcp } from "../shared/session-mcp-contracts.ts";
import { isRecord, type NativeConflictReport } from "../shared/switchboard.ts";

const CLAUDE = ".claude.json";
const CODEX = ".codex/config.toml";
const AGY = ".gemini/config/mcp_config.json";

const claudeSource = [CLAUDE, JSON.parse] as const;
const codexSource = [CODEX, parseToml] as const;
const agySource = [AGY, JSON.parse] as const;
const sources = [claudeSource, codexSource, agySource];

async function readConfig(home: string, file: string, parse: (text: string) => unknown) {
  let text: string;
  try {
    text = await readFile(join(home, file), "utf8");
  } catch (error) {
    if (isRecord(error) && error.code === "ENOENT") return undefined;
    throw error;
  }
  if (!text) return undefined;
  const config = parse(text);
  if (!isRecord(config)) throw new Error("Expected a native configuration object");
  return config;
}

function jsonNames(value: unknown): string[] {
  return isRecord(value) && isRecord(value.mcpServers) ? Object.keys(value.mcpServers) : [];
}

function codexNames(config: Record<string, unknown> | undefined): string[] {
  return isRecord(config?.mcp_servers) ? Object.keys(config.mcp_servers) : [];
}

export async function listNativeMcp(
  provider: string | undefined, cwd: string | undefined, pluginNames: readonly string[], home = homedir(),
): Promise<SessionNativeMcp> {
  const configSource = provider === "claude" ? claudeSource : provider === "codex" ? codexSource
    : provider === "antigravity" || provider === "better-paseo-antigravity" ? agySource : undefined;
  const selected = provider === undefined ? sources : configSource ? [configSource] : [];
  const results = await Promise.allSettled(selected.map(([file, parse]) => readConfig(home, file, parse)));
  const unreadable: string[] = [];
  const sourcesByName = new Map<string, string[]>();
  for (const [index, result] of results.entries()) {
    const [file] = selected[index];
    const source = `~/${file}`;
    if (result.status === "rejected") {
      unreadable.push(source);
      continue;
    }
    const config = result.value;
    const names = new Set(file === CODEX ? codexNames(config) : jsonNames(config));
    if (provider === "claude" && cwd !== undefined && isRecord(config?.projects) && Object.hasOwn(config.projects, cwd)) {
      for (const name of jsonNames(config.projects[cwd])) names.add(name);
    }
    for (const name of names) {
      const files = sourcesByName.get(name);
      if (files) files.push(source);
      else sourcesByName.set(name, [source]);
    }
  }
  const plugin = new Set(pluginNames);
  const entries = Array.from(sourcesByName, ([name, sources]) => ({ name, sources, conflict: plugin.has(name) }));
  return { entries, unreadable };
}

export async function findNativeConflicts(names: readonly string[], home = homedir()): Promise<NativeConflictReport> {
  const results = await Promise.allSettled(sources.map(([file, parse]) => readConfig(home, file, parse)));
  const unreadable: string[] = [];
  const [claude, codex, agy] = results.map((result, index) => {
    if (result.status === "fulfilled") return result.value;
    unreadable.push(`~/${sources[index][0]}`);
    return undefined;
  });
  const matches = new Map(names.map((name) => [name, new Set<string>()]));
  function add(source: string, configuredNames: string[]) {
    for (const name of configuredNames) matches.get(name)?.add(source);
  }

  add(`~/${CLAUDE}`, jsonNames(claude));
  if (isRecord(claude) && isRecord(claude.projects)) {
    for (const [path, project] of Object.entries(claude.projects)) {
      add(`~/${CLAUDE} (project ${path})`, jsonNames(project));
    }
  }
  add(`~/${CODEX}`, codexNames(codex));
  add(`~/${AGY}`, jsonNames(agy));

  const conflicts = Array.from(matches, ([name, sources]) => ({ name, sources: [...sources] }))
    .filter(({ sources }) => sources.length > 0);
  return { conflicts, unreadable };
}
