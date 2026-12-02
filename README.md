# MCP Switchboard

[简体中文](README.zh-CN.md)

Maintain one MCP server list per Paseo host and inject enabled servers into your agents when they start.

![MCP Switchboard settings screen](assets/settings-servers.png)

## Why

Paseo does not have built-in global MCP management, so each CLI (Claude Code, Codex, Antigravity, and others) keeps its own separate config file. MCP Switchboard lets you maintain a single list on each Paseo host. Every time an interactive agent starts, Paseo injects the enabled servers from that list and converts them into each provider's format—without writing to any native CLI config files.

## Installation

Requires Paseo 0.18.2 or later with plugins enabled on the daemon (**Settings > Plugins > Enable plugins**). The daemon host must also have `npm` available; the install preparation step only installs a locked TOML parser (`smol-toml`) used to read Codex config for name-conflict checks.

Install from the Paseo plugin registry (available once published):

```bash
paseo plugin add john-lo7798/paseo-mcp-switchboard
```

Install directly from GitHub:

```bash
paseo plugin add git:john-lo7798/paseo-mcp-switchboard
```

You can also install the plugin in the Paseo app under **Settings > Plugins**.

## Usage

1. Open **Settings > Plugins > MCP Switchboard** (or press Cmd+K, or Ctrl+K on Windows/Linux, and search for "MCP").
2. Add, edit, enable, or disable **stdio**, **HTTP**, or **SSE** servers.
3. To bulk-import servers, paste JSON containing an `mcpServers` object (or a plain map of server names to configs). Valid entries are previewed and names already on your list are skipped automatically:

```json
{
  "mcpServers": {
    "filesystem": {
      "command": "npx",
      "args": ["-y", "@modelcontextprotocol/server-filesystem", "/path/to/dir"]
    },
    "my-api": {
      "type": "http",
      "url": "https://api.example.com/mcp",
      "headers": {
        "Authorization": "Bearer YOUR_TOKEN"
      }
    }
  }
}
```

4. Under **Providers**, select the providers that should receive injected servers. By default, `claude`, `codex`, `antigravity`, and `better-paseo-antigravity` are selected (all four have been verified to receive and call injected MCP tools).
5. **Test connections:** Click **Test** on any saved HTTP or stdio server to verify connectivity and inspect the first page of tools. Testing a stdio server opens a confirmation dialog first (showing the host, command, arguments, and environment variable names); cancelling downloads and runs nothing. Legacy SSE tests are not supported.
6. **Export configuration:** Click **Export configuration** to generate **Claude JSON**, **Codex TOML**, or **Antigravity JSON** from your saved, enabled servers for manual copying. Export never writes files to disk.

Changes apply to agents started or restarted after saving.

## Rules and limitations

- **Skipped agents:** Agents with the Bots label (`paseo-bots.bot`), history-only opens, and unselected providers are skipped.
- **Name collisions with agents or other plugins:** Switchboard cannot see MCP servers saved on an individual agent or injected by other plugins. If a name collides with either, Paseo prevents that agent from starting and names both sources in the error.
- **Name collisions with native CLI configs:** Saving reads Claude Code, Codex, and Antigravity native config files (read-only) and warns about matching names. All four verified providers load only one copy without error, but which copy takes effect differs:
  - `claude` (`~/.claude.json`, global and project-level) and `codex` (`~/.codex/config.toml`): the **plugin-injected version** takes effect.
  - `antigravity` and `better-paseo-antigravity` (`~/.gemini/config/mcp_config.json`): the **native config version** takes effect, and the matching plugin entry is silently ignored (for example, updating a token in Switchboard will not take effect for those agents).
  - The save-time warning is there to help you avoid this; keep each server in one place.
- **Unsupported providers:** Select only providers that support MCP. Selecting an unsupported provider causes its agents to fail to start.
- **Data storage:** The server list and any tokens in headers or environment variables are stored in plain text on the daemon machine under `~/.paseo/plugin-settings/mcp-switchboard/` (mode `600`) and passed to selected providers when an agent starts.
- **Connection testing:** Runs against saved settings only (save draft changes first). Stdio tests run the saved command on the daemon host (up to 60 seconds) and may download packages when using tools like `npx`, `uvx`, or `docker`; a confirmation dialog is always shown first, and cancelling downloads and runs nothing.
- **Not supported yet:** OAuth browser sign-in, Composio integration, legacy SSE connection testing, and writing back to native CLI config files. OAuth (0.3.0) and Composio integration (0.4.0) are planned.

## Development

```bash
npm install
npm run typecheck
npm test
```

Install and test your local checkout with Paseo:

```bash
paseo plugin install /absolute/path/to/paseo-mcp-switchboard
paseo plugin reload mcp-switchboard
paseo plugin logs mcp-switchboard
```

## License

[MIT](LICENSE)
