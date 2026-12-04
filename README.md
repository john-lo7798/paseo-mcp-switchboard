# MCP Switchboard

[简体中文](README.zh-CN.md) · [Changelog](CHANGELOG.md)

Maintain one MCP server list per Paseo host and inject enabled servers into your agents when they start.

![MCP Switchboard settings screen](assets/settings-servers.png)

## Why

Paseo does not have built-in global MCP management, so each CLI (Claude Code, Codex, Antigravity, and others) keeps its own separate config file. MCP Switchboard lets you maintain a single list on each Paseo host. Every time an interactive agent starts, Paseo injects the enabled servers from that list and converts them into each provider's format—without writing to any native CLI config files.

## Installation

Requires Paseo 0.18.2 or later with plugins enabled on the daemon (**Settings > Plugins > Enable plugins**). The daemon host must also have `npm` available; the install preparation step only installs two locked packages: a TOML parser (`smol-toml`, used to read Codex config for name-conflict checks) and a zero-dependency OAuth client (`oauth4webapi`).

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

4. **Choose which providers receive servers:** Providers is a global setting. By default after installation, `claude`, `codex`, `antigravity`, and `better-paseo-antigravity` are selected (all four have been verified to receive and call injected MCP tools). Enabled servers (including Composio MCP) are injected into the selected providers; if no providers are selected, nothing is injected and the settings screen shows a warning. Click **Manage providers** above the server list to toggle or add providers.
5. **OAuth sign-in:** For remote Streamable HTTP MCP servers that support Dynamic Client Registration (such as Notion or Linear), turn on **OAuth sign-in** in the server editor (requires an HTTPS URL; `localhost`/`127.0.0.1` is allowed for local development), save the entry, then click **Sign in** and **Authorize in browser**.
6. **Test connections:** Click **Test** on any saved HTTP or stdio server to verify connectivity and inspect the first page of tools. Testing a stdio server opens a confirmation dialog first (showing the host, command, arguments, and environment variable names); cancelling downloads and runs nothing. Legacy SSE tests are not supported.
7. **Export configuration:** Click **Export configuration** to generate **Claude JSON**, **Codex TOML**, or **Antigravity JSON** from your saved, enabled servers for manual copying. Export leaves out OAuth credentials stored by the plugin (OAuth entries export only the upstream URL, so you sign in again in the target CLI), while URLs, headers, and environment variables you entered are exported as written. Export never writes files to disk.

Changes apply to agents started or restarted after saving.

## In-session MCP indicator

Running sessions, new-session drafts, and New workspace show a read-only **MCP** entry in the composer toolbar when there is room. On phones and narrow screens (and when controls overflow on narrower desktop windows), the entry appears as a full-width row at the bottom of the **Agent settings** sheet opened from the model button (or the model selector dialog on desktop):

- **Entry status:** Shows the number of MCP servers injected (or to be injected) by Switchboard. An amber dot appears when an enabled server was skipped due to an error (OAuth not signed in or expired, local gateway not running, Composio unavailable) or when saved settings have changed since the session started; intentionally disabled servers and unchecked providers do not trigger the dot. A `~` prefix marks an estimate when no session record is available, a red dot with `0` / **Unavailable** indicates unreadable settings, and `!` with a red dot indicates a load error (with a **Retry** button inside). The indicator never shows a green "connected" dot because the plugin cannot tell whether the provider connected to an MCP server.
- **Injected by this plugin:** Lists this session's exact injected and skipped entries (type: **Standard**, **OAuth**, or **Composio**) along with skip reasons. New-session drafts show a preview of what will be injected on the first message (or prompt you to choose a model when the provider is not yet selected). If no record exists for a running session (for example after a plugin reload or once more than 50 newer sessions have opened), it shows an estimate from current settings and marks it as estimated. When saved settings differ from what was injected at session start, a banner reminds you to restart the session to apply changes.
- **Native config:** Shows MCP server names inferred read-only from the current provider's native CLI config file (`~/.claude.json` including a matching project entry for `claude`, `~/.codex/config.toml` for `codex`, `~/.gemini/config/mcp_config.json` for `antigravity` and `better-paseo-antigravity`), or all three files when a draft has no model selected. Marked as inferred and possibly incomplete, highlighting duplicate names that match a Switchboard entry and listing any config files that could not be read.
- **Read-only dialog:** Opening the entry shows a centered dialog on desktop and Paseo's bottom sheet on phones and narrow screens. Entries are read-only; use **Open MCP Switchboard settings** at the bottom of the dialog to make changes.
- **Not shown here:** Paseo built-in MCPs, MCPs injected by other plugins, project `.mcp.json` files, CLI-plugin MCPs, and `codex_apps` are not visible here, and actual connection status is unknown.

## OAuth sign-in and local gateway

- **How sign-in works (desktop vs. phone/remote):** Sign-in takes two clicks (**Sign in** → **Authorize in browser**). On the same machine as the daemon, approving in your browser redirects to `127.0.0.1` and completes automatically. On a phone or another computer, the page after approving will fail to load—that is expected. Copy the full URL from your browser's address bar, return to Paseo, expand **Signing in on another device?**, paste it, and click **Finish sign-in** (within 10 minutes).
- **Local gateway:** Switchboard runs an HTTP gateway bound only to `127.0.0.1` inside the plugin process. Each agent receives a local gateway URL and a local passcode scoped to that agent and that OAuth server. Real access and refresh tokens stay in the plugin process and refresh automatically. **Disconnect** (in the server card's `…` menu) immediately stops that server's open connections. **Clear all credentials** immediately stops all open OAuth connections. After you disable or delete an entry, the gateway rejects new requests to it. Open connections continue until they end.
- **Credential storage:** OAuth credentials are stored on the daemon host at `$PASEO_HOME/plugin-data/mcp-switchboard/credentials.json` (`PASEO_HOME` defaults to `~/.paseo`; directory mode `700`, file mode `600`, unencrypted JSON). Switchboard assumes a single-user host: any process running as the same OS user (including agents) can read this file.
- **Revocation and uninstall cleanup:** Switchboard only asks the authorization server to revoke tokens when you explicitly click **Disconnect** or **Clear all credentials**. Editing, renaming, disabling, or deleting an entry does not revoke remote access; unused authorizations appear under **OAuth credentials** so you can disconnect them manually. Uninstalling the plugin leaves `credentials.json` on disk—click **Clear all credentials** before uninstalling, or delete the file manually afterward.

## Composio

In Switchboard settings, enable **Composio MCP**, choose its server name, and sign in in your browser or paste an `ak_` project key. The key comes from a Composio developer project, and accounts connected with it are separate from those connected through browser sign-in. Use **Composio apps** to see connected apps at the top, search for a toolkit, browse tools, and manage accounts. The Paseo daemon fetches each uncached logo from `logos.composio.dev` without credentials, renders it locally as a PNG, and sends the PNG to the app. The list loads independently of its icons. An initial appears while an icon loads or if the daemon cannot fetch or render it. **Connect account** prepares a link. Select **Open authorization page** to finish in your browser. Account renaming uses the Composio API and may depend on your account type.

The gateway uses one Tool Router session per host with Composio credentials. Each agent receives a local gateway address and a local passcode scoped to its own Composio connection. You can also add `https://connect.composio.dev/mcp` as a separate OAuth server. Managed Composio entries are skipped on export. See the overview for how Composio handles tool data and how to clear credentials before uninstalling.

## Rules and limitations

- **Skipped agents:** Agents with the Bots label (`paseo-bots.bot`), history-only opens, and unselected providers are skipped.
- **Name collisions with agents or other plugins:** Switchboard cannot see MCP servers saved on an individual agent or injected by other plugins. If a name collides with either, Paseo prevents that agent from starting and names both sources in the error.
- **Name collisions with native CLI configs:** Saving reads Claude Code, Codex, and Antigravity native config files (read-only) and warns about matching names. All four verified providers load only one copy without error, but which copy takes effect differs:
  - `claude` (`~/.claude.json`, global and project-level) and `codex` (`~/.codex/config.toml`): the **plugin-injected version** takes effect.
  - `antigravity` and `better-paseo-antigravity` (`~/.gemini/config/mcp_config.json`): the **native config version** takes effect, and the matching plugin entry is silently ignored (for example, updating a token in Switchboard will not take effect for those agents).
  - The save-time warning is there to help you avoid this; keep each server in one place.
- **Unsupported providers:** Select only providers that support MCP. Selecting an unsupported provider causes its agents to fail to start.
- **Data storage:** The server list and any tokens in headers or environment variables are stored in plain text on the daemon machine under `~/.paseo/plugin-settings/mcp-switchboard/` (mode `600`) and passed to selected providers when an agent starts.
- **In-session status privacy and uninstall residue:** To match a composer to its running agent, the plugin writes a random identifier (`mcpSwitchboardTag`, containing no secrets) once into the agent's `metadata`; uninstalling the plugin leaves this tag in existing agents' metadata. Per-session injection records are kept in daemon memory only (up to 50 sessions, cleared on plugin reload, never written to disk). The session dialog displays only server names, types, status, and skip reasons—never URLs, headers, env values, or tokens—and reads only server names from native CLI config files.
- **Connection testing:** Runs against saved settings only. Stdio tests run the saved command on the daemon host (up to 60 seconds) and may download packages when using tools like `npx`, `uvx`, or `docker`; a confirmation dialog is always shown first, and cancelling downloads and runs nothing.
- **Not supported yet:** OAuth and connection testing for legacy SSE, and writing back to native CLI config files.

## Development

```bash
npm install
npm run typecheck
npm test
```

CI runs the type check, tests, and client audit on Node 22 and Node 26.

Install and test your local checkout with Paseo:

```bash
paseo plugin install /absolute/path/to/paseo-mcp-switchboard
paseo plugin reload mcp-switchboard
paseo plugin logs mcp-switchboard
```

## License

[MIT](LICENSE)
