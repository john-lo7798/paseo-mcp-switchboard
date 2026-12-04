import assert from "node:assert/strict";
import { mkdir, mkdtemp, rmdir, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { findNativeConflicts, listNativeMcp } from "./native-conflicts.ts";

async function fixtureHome(t: TestContext) {
  const home = await mkdtemp(join(tmpdir(), "mcp-switchboard-"));
  const codexDir = join(home, ".codex");
  const geminiDir = join(home, ".gemini");
  const geminiConfigDir = join(geminiDir, "config");
  const files: string[] = [];
  t.after(async () => {
    for (const file of files) await unlink(file);
    await rmdir(geminiConfigDir);
    await rmdir(geminiDir);
    await rmdir(codexDir);
    await rmdir(home);
  });
  await mkdir(codexDir);
  await mkdir(geminiConfigDir, { recursive: true });
  return {
    home,
    async write(relativePath: string, contents: string) {
      const path = join(home, relativePath);
      await writeFile(path, contents);
      if (!files.includes(path)) files.push(path);
    },
  };
}

test("reports Claude global and project entries, plus quoted Codex servers with subtables", async (t) => {
  const { home, write } = await fixtureHome(t);
  await write(".claude.json", JSON.stringify({
    mcpServers: { both: { command: "example" } },
    projects: {
      "/work/repo": { mcpServers: { both: {}, project: {} } },
      "/work/other": { mcpServers: { project: {} } },
    },
  }));
  await write(".codex/config.toml", String.raw`
[mcp_servers.both.env] # implicit parent
token = "fixture"
[mcp_servers."quoted-server"] # named server
command = "example"
[mcp_servers."quoted-server".env]
token = "fixture"
[mcp_servers.'literal']
[mcp_servers."esc\u0061ped"]
[mcp_servers."wide\U0000002dkey"]
[mcp_servers."dotted.name".env]
# [mcp_servers.commented]
`);
  await write(".gemini/config/mcp_config.json", "");

  assert.deepEqual(await findNativeConflicts([
    "both", "project", "quoted-server", "literal", "escaped", "wide-key", "dotted", "env", "commented", "missing",
  ], home), {
    conflicts: [
      { name: "both", sources: ["~/.claude.json", "~/.claude.json (project /work/repo)", "~/.codex/config.toml"] },
      { name: "project", sources: ["~/.claude.json (project /work/repo)", "~/.claude.json (project /work/other)"] },
      { name: "quoted-server", sources: ["~/.codex/config.toml"] },
      { name: "literal", sources: ["~/.codex/config.toml"] },
      { name: "escaped", sources: ["~/.codex/config.toml"] },
      { name: "wide-key", sources: ["~/.codex/config.toml"] },
    ],
    unreadable: [],
  });
});

test("skips absent files and still reads Antigravity when another source is malformed", async (t) => {
  const { home, write } = await fixtureHome(t);
  assert.deepEqual(await findNativeConflicts(["remote"], home), { conflicts: [], unreadable: [] });
  await write(".claude.json", '{"mcpServers":');
  await write(".gemini/config/mcp_config.json", '{"mcpServers":{"remote":{"url":"https://example.test"}}}');
  assert.deepEqual(await findNativeConflicts(["remote", "other", "remote"], home), {
    conflicts: [{ name: "remote", sources: ["~/.gemini/config/mcp_config.json"] }],
    unreadable: ["~/.claude.json"],
  });
});

test("finds inline Codex MCP tables while ignoring section lookalikes in multiline strings", async (t) => {
  const { home, write } = await fixtureHome(t);
  await write(".codex/config.toml", `
instructions = """Example configuration:
[mcp_servers.lookalike]
"""
example = '''Another example:
[mcp_servers.literal-lookalike]
'''

[mcp_servers]
inline = { command = "example", args = ["run"] }

[mcp_servers.standard]
url = "https://example.test/mcp"
`);
  const report = await findNativeConflicts(["inline", "standard", "lookalike", "literal-lookalike"], home);
  assert.deepEqual(report, {
    conflicts: [
      { name: "inline", sources: ["~/.codex/config.toml"] },
      { name: "standard", sources: ["~/.codex/config.toml"] },
    ],
    unreadable: [],
  });
});

test("reports malformed or unreadable config sources without exposing errors or contents", async (t) => {
  const { home, write } = await fixtureHome(t);
  await write(".claude.json", '{"mcpServers": "private-fixture"');
  await write(".codex/config.toml", '[mcp_servers.incomplete');
  const blocked = join(home, ".gemini", "config", "mcp_config.json");
  await mkdir(blocked);
  try {
    assert.deepEqual(await findNativeConflicts([], home), {
      conflicts: [],
      unreadable: ["~/.claude.json", "~/.codex/config.toml", "~/.gemini/config/mcp_config.json"],
    });
  } finally {
    await rmdir(blocked);
  }
});

test("lists only the selected provider and Claude's exact project without exposing config values", async (t) => {
  const { home, write } = await fixtureHome(t);
  await write(".claude.json", JSON.stringify({
    mcpServers: { global: { url: "https://user:fixture-password@example.test" } },
    projects: {
      "/work/repo": { mcpServers: { project: { env: { TOKEN: "private-project" } }, global: {} } },
      "/work/repo/other": { mcpServers: { other: {} } },
    },
  }));
  await write(".codex/config.toml", '[mcp_servers."codex-only"]\nurl = "https://private-codex.example.test"');
  await write(".gemini/config/mcp_config.json", '{"mcpServers":{"agy-only":{"headers":{"Authorization":"private-agy"}}}}');
  const pluginNames = ["project", "agy-only"];
  const global = { name: "global", sources: ["~/.claude.json"], conflict: false };
  assert.deepEqual(await listNativeMcp("claude", "/work/repo", pluginNames, home), {
    entries: [global, { name: "project", sources: ["~/.claude.json"], conflict: true }], unreadable: [],
  });
  for (const cwd of [undefined, "/work/repo/", "/work"]) {
    assert.deepEqual(await listNativeMcp("claude", cwd, pluginNames, home), { entries: [global], unreadable: [] });
  }
  assert.deepEqual(await listNativeMcp("codex", "/work/repo", pluginNames, home), {
    entries: [{ name: "codex-only", sources: ["~/.codex/config.toml"], conflict: false }], unreadable: [],
  });
  for (const provider of ["antigravity", "better-paseo-antigravity"]) {
    assert.deepEqual(await listNativeMcp(provider, "/work/repo", pluginNames, home), {
      entries: [{ name: "agy-only", sources: ["~/.gemini/config/mcp_config.json"], conflict: true }], unreadable: [],
    });
  }
  assert.deepEqual(await listNativeMcp("other", "/work/repo", pluginNames, home), { entries: [], unreadable: [] });
});

test("reports unreadable configs only for the selected provider and treats missing files as empty", async (t) => {
  const { home, write } = await fixtureHome(t);
  await write(".claude.json", '{"mcpServers": "private-fixture"');
  const blocked = join(home, ".gemini", "config", "mcp_config.json");
  await mkdir(blocked);
  try {
    assert.deepEqual(await listNativeMcp("claude", undefined, [], home), { entries: [], unreadable: ["~/.claude.json"] });
    assert.deepEqual(await listNativeMcp("codex", undefined, [], home), { entries: [], unreadable: [] });
    assert.deepEqual(await listNativeMcp("antigravity", undefined, [], home), { entries: [], unreadable: ["~/.gemini/config/mcp_config.json"] });
  } finally {
    await rmdir(blocked);
  }
});

test("merges all CLI configs by name when no provider is selected, using only Claude's top level", async (t) => {
  const { home, write } = await fixtureHome(t);
  await write(".claude.json", JSON.stringify({
    mcpServers: { shared: { url: "https://user:fixture-password@example.test" }, claude: {} },
    projects: { "/work/repo": { mcpServers: { project: {} } } },
  }));
  await write(".codex/config.toml", "[mcp_servers.shared]\n[mcp_servers.codex.env]\nTOKEN = 'fixture-token'");
  await write(".gemini/config/mcp_config.json", '{"mcpServers":{"shared":{},"agy":{}}}');
  const expected = {
    entries: [
      { name: "shared", sources: ["~/.claude.json", "~/.codex/config.toml", "~/.gemini/config/mcp_config.json"], conflict: true },
      { name: "claude", sources: ["~/.claude.json"], conflict: false },
      { name: "codex", sources: ["~/.codex/config.toml"], conflict: false },
      { name: "agy", sources: ["~/.gemini/config/mcp_config.json"], conflict: false },
    ],
    unreadable: [],
  };
  assert.deepEqual(await listNativeMcp(undefined, undefined, ["shared"], home), expected);
  assert.deepEqual(await listNativeMcp(undefined, "/work/repo", ["shared"], home), expected);
});

test("lists unreadable files alongside the available configs when no provider is selected", async (t) => {
  const { home, write } = await fixtureHome(t);
  await write(".claude.json", '{"mcpServers":{"claude":{}}}');
  await write(".codex/config.toml", "[mcp_servers.invalid");
  await write(".gemini/config/mcp_config.json", '{"mcpServers":{"agy":{}}}');
  assert.deepEqual(await listNativeMcp(undefined, undefined, [], home), {
    entries: [
      { name: "claude", sources: ["~/.claude.json"], conflict: false },
      { name: "agy", sources: ["~/.gemini/config/mcp_config.json"], conflict: false },
    ],
    unreadable: ["~/.codex/config.toml"],
  });
});
