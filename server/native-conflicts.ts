import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { parse as parseToml } from "smol-toml";
import { isRecord, type NativeConflictReport } from "../shared/switchboard.ts";

const CLAUDE = ".claude.json";
const CODEX = ".codex/config.toml";
const AGY = ".gemini/config/mcp_config.json";

const sources = [[CLAUDE, JSON.parse], [CODEX, parseToml], [AGY, JSON.parse]] as const;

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
  if (isRecord(codex?.mcp_servers)) add(`~/${CODEX}`, Object.keys(codex.mcp_servers));
  add(`~/${AGY}`, jsonNames(agy));

  const conflicts = Array.from(matches, ([name, sources]) => ({ name, sources: [...sources] }))
    .filter(({ sources }) => sources.length > 0);
  return { conflicts, unreadable };
}
