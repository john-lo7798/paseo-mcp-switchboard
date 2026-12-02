import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { isRecord, type NativeConflict } from "../shared/switchboard.ts";

const CLAUDE = ".claude.json";
const CODEX = ".codex/config.toml";
const AGY = ".gemini/config/mcp_config.json";

const tomlKey = String.raw`(?:[A-Za-z0-9_-]+|"(?:[^"\\\r\n]|\\(?:["\\bfnrt]|u[0-9A-Fa-f]{4}|U[0-9A-Fa-f]{8}))*"|'[^'\r\n]*')`;
const codexHeader = new RegExp(
  String.raw`^[\t ]*\[[\t ]*mcp_servers[\t ]*\.[\t ]*(${tomlKey})(?:[\t ]*\.[\t ]*${tomlKey})*[\t ]*\][\t ]*(?:#.*)?\r?$`,
  "gm",
);

function codexNames(text: string): string[] {
  return Array.from(text.matchAll(codexHeader), ([, key]) => {
    if (key.startsWith("'")) return key.slice(1, -1);
    if (!key.startsWith('"')) return key;
    return key.slice(1, -1).replace(/\\(?:u([\da-fA-F]{4})|U([\da-fA-F]{8})|.)/g, (_, short, long) => {
      const code = Number.parseInt(short ?? long ?? "", 16);
      // Only ASCII can match a Switchboard name.
      return code <= 0x7f ? String.fromCharCode(code) : "\uFFFD";
    });
  });
}

async function readText(home: string, file: string): Promise<string> {
  try {
    return await readFile(join(home, file), "utf8");
  } catch {
    return "";
  }
}

function readJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function jsonNames(value: unknown): string[] {
  return isRecord(value) && isRecord(value.mcpServers) ? Object.keys(value.mcpServers) : [];
}

export async function findNativeConflicts(names: readonly string[], home = homedir()): Promise<NativeConflict[]> {
  if (!names.length) return [];
  const [claudeText, codexText, agyText] = await Promise.all([
    readText(home, CLAUDE), readText(home, CODEX), readText(home, AGY),
  ]);
  const matches = new Map(names.map((name) => [name, new Set<string>()]));
  function add(source: string, configuredNames: string[]) {
    for (const name of configuredNames) matches.get(name)?.add(source);
  }

  const claude = readJson(claudeText);
  add(`~/${CLAUDE}`, jsonNames(claude));
  if (isRecord(claude) && isRecord(claude.projects)) {
    for (const [path, project] of Object.entries(claude.projects)) {
      add(`~/${CLAUDE} (project ${path})`, jsonNames(project));
    }
  }
  add(`~/${CODEX}`, codexNames(codexText));
  add(`~/${AGY}`, jsonNames(readJson(agyText)));

  return Array.from(matches, ([name, sources]) => ({ name, sources: [...sources] }))
    .filter(({ sources }) => sources.length > 0);
}
