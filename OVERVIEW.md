MCP Switchboard lets you maintain one MCP server list per Paseo host and inject enabled servers into your agents when they start.

## How it works

When an interactive agent starts on a selected provider, Paseo passes the enabled servers from this list directly to that provider. Injection has been verified on `claude`, `codex`, `antigravity`, and `better-paseo-antigravity` (receiving and calling injected MCP tools).

Switchboard only injects into providers selected in settings. Agents with the Bots label (`paseo-bots.bot`) and history-only opens are skipped. Switchboard never writes to native CLI configuration files.

## Setup

Open **Settings → Plugins → MCP Switchboard** (or press Cmd+K, or Ctrl+K on Windows/Linux, and search for "MCP") to add, edit, enable, or disable stdio, HTTP, and SSE servers. You can also paste JSON (either an `mcpServers` object or a map of server names to configurations) to preview valid entries and automatically skip names already on your list.

Use **Test** on any saved HTTP or stdio server to verify connectivity and inspect its first page of tools. Use **Export configuration** to generate Claude JSON, Codex TOML, or Antigravity JSON text from your saved, enabled servers for copying—export only produces text and never writes files.

For Streamable HTTP servers that support dynamic client registration (such as Notion or Linear), turn on **OAuth sign-in** in the editor (HTTPS URL required; `localhost` and `127.0.0.1` are allowed for local development). Save the entry, click **Sign in**, then click **Authorize in browser**. On a phone or remote browser, the callback page will not load—that is expected; copy the full URL from your browser's address bar, open **Signing in on another device?** in Paseo, and paste it to finish sign-in within 10 minutes. Exported OAuth entries contain only the upstream URL (no tokens) and require sign-in in the destination CLI.

In the **Providers** section, select only providers that support MCP. Selecting an unsupported provider causes its agents to fail to start. Requires Paseo 0.18.2 or later.

## Data, conflicts, and limitations

- **Storage and data flow:** The server list and any tokens entered in headers or environment variables are stored in plain text on the daemon machine under `~/.paseo/plugin-settings/mcp-switchboard/` (mode `600`) and passed to the selected provider when an agent starts.
- **OAuth credentials and local gateway:** OAuth credentials are stored on the daemon host at `$PASEO_HOME/plugin-data/mcp-switchboard/credentials.json` (`PASEO_HOME` defaults to `~/.paseo`; directory mode `700`, file mode `600`, unencrypted JSON). Agents connect through a local HTTP gateway on `127.0.0.1` using a local bearer token while real OAuth tokens stay in the plugin process and refresh automatically. Switchboard only asks the authorization server to revoke tokens when you click **Disconnect** or **Clear all credentials** (editing, renaming, disabling, or deleting an entry does not revoke remote access; unused authorizations appear under **OAuth credentials**). Switchboard assumes a single-user host: processes running as the same OS user can read the credential file. Uninstalling the plugin leaves the file on disk—use **Clear all credentials** before uninstalling or remove the file manually.
- **Native config warnings:** Saving reads native configuration files for Claude Code, Codex, and Antigravity (read-only) and shows an advisory warning for matching names. When a name matches, all four verified providers load only one copy without error, but which copy wins differs: in `claude` (`~/.claude.json`, global and project-level) and `codex` (`~/.codex/config.toml`), the plugin-injected version takes effect; in `antigravity` and `better-paseo-antigravity` (`~/.gemini/config/mcp_config.json`), the native config version takes effect and the matching plugin entry is silently ignored (for example, updating a token in Switchboard will not take effect for those agents). The save-time warning helps you avoid this—keep each server in one place.
- **Agent and plugin name collisions:** Switchboard cannot see MCP servers saved on an individual agent or injected by other plugins. If a name collides with either, Paseo stops that agent from starting and names both sources in the error.
- **Connection testing and software downloads:** Testing a saved stdio server runs that command on the daemon host (up to 60 seconds, after which Paseo stops the process and its children). Commands such as `npx`, `uvx`, `bunx`, `pnpm dlx`, or `docker` may download and execute packages from npm, PyPI, or a container registry. Switchboard always asks for explicit confirmation first; cancelling leaves everything undownloaded and unexecuted.
- **Not supported yet:** Composio integration (not implemented yet, planned for 0.4.0), OAuth and connection testing for legacy SSE, and writing back to native CLI config files.
